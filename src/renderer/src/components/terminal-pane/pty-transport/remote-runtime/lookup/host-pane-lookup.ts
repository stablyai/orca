import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type {
  RuntimeTerminalResolvePane,
  RuntimeTerminalShow
} from '#shared/terminal/runtime/runtime-terminal-contracts'
import {
  isWebTerminalSurfaceTabId,
  toHostSessionTabId
} from '#shared/workspace-layout/terminal-surface-id'
import type { TabActivationIntent } from '#shared/workspace-layout/tab-groups/tab-activation-intent'
import { runtimeTerminalErrorMessage } from '@/runtime/hosted-terminals/streams/runtime-terminal-error-message'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import {
  listRemoteRuntimeSessionTabsAfterCurrentInFlight,
  type RemoteRuntimeSessionTabsAnswer
} from '@/runtime/web-session-tabs-sync/inventory/remote-runtime-session-tabs-inflight'
import { hostActivationResumeHintParams } from '../attachment/host-activation-resume-hint'
import { sameWhenBothKnown } from '../attachment/remote-terminal-host-exit-record'
import type { PaneHostCalls } from '../host/pane-host-calls'
import type { IpcPtyTransportOptions } from '../../pty-transport-types'
import { hostPaneSurfaces, readyHostSurface } from './host-pane-surfaces'

type HostCall = PaneHostCalls['call']

type PersistedPane =
  | { kind: 'resolved'; terminal: RuntimeTerminalResolvePane }
  | { kind: 'absent' }
  | { kind: 'unavailable' }

/** Asks the host which terminal belongs to this pane, one question at a time. It binds nothing, and all it remembers is that an older host cannot resolve a pane. */
export class HostPaneLookup {
  readonly worktreeId: string | undefined
  readonly leafId: string | undefined
  private readonly tabId: string | undefined
  private cannotResolve = false

  constructor(
    private readonly environmentId: string,
    private readonly options: Pick<
      IpcPtyTransportOptions,
      'worktreeId' | 'tabId' | 'leafId' | 'resumeHintForUserOpen'
    >,
    private readonly hostCalls: Pick<PaneHostCalls, 'callForRecovery' | 'callOptional'>,
    private readonly onReadySurface: (incarnationId: string | null) => void
  ) {
    this.worktreeId = options.worktreeId
    this.leafId = options.leafId
    this.tabId = options.tabId
  }

  /** The host said it has no `terminal.resolvePane`, as older ones do. */
  get hostCannotResolve(): boolean {
    return this.cannotResolve
  }

  /** The host's tabs, and it starts the terminal of this one if it has none: pending host surfaces materialize only this way. */
  async activateTab(
    worktreeId: string,
    hostTabId: string,
    intent: TabActivationIntent,
    call: HostCall,
    timeoutMs?: number
  ): Promise<RuntimeMobileSessionTabsResult> {
    const hintParams = hostActivationResumeHintParams(intent, this.options.resumeHintForUserOpen)
    return call<RuntimeMobileSessionTabsResult>(
      'session.tabs.activate',
      {
        worktree: toRuntimeWorktreeSelector(worktreeId),
        tabId: hostTabId,
        ...(this.leafId ? { leafId: this.leafId } : {}),
        notifyClients: false,
        navigation: 'caller',
        intent,
        ...hintParams
      },
      timeoutMs
    )
  }

  /** The host's tabs as they are from now on: a listing that began earlier cannot prove that a pane is gone (#20923). Not async: another promise step could let another event in between. */
  listTabs(
    worktreeId: string,
    call: HostCall,
    timeoutMs?: number
  ): Promise<RemoteRuntimeSessionTabsAnswer> {
    return listRemoteRuntimeSessionTabsAfterCurrentInFlight({
      environmentId: this.environmentId,
      worktreeId,
      load: async () => ({
        snapshot: await call<RuntimeMobileSessionTabsResult>(
          'session.tabs.list',
          { worktree: toRuntimeWorktreeSelector(worktreeId) },
          timeoutMs
        )
      })
    })
  }

  /** The terminal the pane can attach to now. Seeing one tells the pane its incarnation at once, even when a newer open has taken over. */
  readyHandle(snapshot: RuntimeMobileSessionTabsResult, hostTabId: string): string | null {
    const ready = readyHostSurface(snapshot, hostTabId, this.leafId)
    if (!ready) {
      return null
    }
    this.onReadySurface(ready.incarnationId)
    return ready.handle
  }

  /** The terminal behind a pane that mirrors a host tab, or null when the host does not say. */
  async resolveMirror(hostTabId: string): Promise<RuntimeTerminalResolvePane | null> {
    const { leafId, worktreeId } = this
    if (!leafId || !worktreeId || this.cannotResolve) {
      return null
    }
    try {
      const resolved = await this.hostCalls.callOptional<{ terminal: RuntimeTerminalResolvePane }>(
        'terminal.resolvePane',
        { paneKey: `${hostTabId}:${leafId}`, worktreeId }
      )
      // Why: wire data; an answer without a pane must read as unresolved, not throw past this catch.
      return resolved.terminal ?? null
    } catch (error) {
      if (error instanceof RuntimeRpcCallError && error.code === 'method_not_found') {
        this.cannotResolve = true
      }
      return null
    }
  }

  /** The terminal behind a pane this client saved itself. Throws when the host names one that is not this pane's. */
  async resolvePersisted(call: HostCall): Promise<PersistedPane> {
    const { tabId, leafId, worktreeId } = this
    if (!tabId || !leafId || !worktreeId) {
      return { kind: 'unavailable' }
    }
    const paneKey = `${tabId}:${leafId}`
    if (this.cannotResolve) {
      return { kind: 'unavailable' }
    }
    let terminal: RuntimeTerminalResolvePane
    try {
      const resolved = await call<{ terminal: RuntimeTerminalResolvePane }>(
        'terminal.resolvePane',
        { paneKey, worktreeId }
      )
      terminal = resolved.terminal
    } catch (error) {
      const message = runtimeTerminalErrorMessage(error)
      if (error instanceof RuntimeRpcCallError && error.code === 'method_not_found') {
        this.cannotResolve = true
        return { kind: 'unavailable' }
      }
      if (message.includes('terminal_not_found')) {
        // Why: the host's own pane registry answered, so this is removal evidence, not lost contact.
        return { kind: 'absent' }
      }
      if (message.includes('method_not_found')) {
        return { kind: 'unavailable' }
      }
      throw error
    }
    if (
      terminal.tabId !== tabId ||
      terminal.leafId !== leafId ||
      (terminal.worktreeId !== undefined && terminal.worktreeId !== worktreeId)
    ) {
      throw new Error('terminal_owner_mismatch')
    }
    if (terminal.worktreeId === undefined) {
      const { snapshot: listed } = await this.listTabs(worktreeId, call)
      const exactLegacyOwner = hostPaneSurfaces(listed, tabId, leafId).some(
        (surface) => surface.status === 'ready' && surface.terminal === terminal.handle
      )
      if (!exactLegacyOwner) {
        // Why: legacy resolvePane responses lack worktree identity; only the scoped session snapshot can authorize adoption.
        throw new Error('terminal_owner_mismatch')
      }
    }
    return { kind: 'resolved', terminal }
  }

  /** Whether the pane is still the exited terminal's. False: a new one took its place. */
  async stillHolds(
    exitedHandle: string,
    exited: Pick<RuntimeTerminalShow, 'ptyId' | 'incarnationId'>
  ): Promise<boolean> {
    const { tabId, leafId, worktreeId } = this
    if (!tabId || !leafId || !worktreeId) {
      return true
    }
    const paneTabId = isWebTerminalSurfaceTabId(tabId) ? toHostSessionTabId(tabId) : tabId
    try {
      if (isWebTerminalSurfaceTabId(tabId)) {
        const { snapshot } = await this.listTabs(worktreeId, this.hostCalls.callForRecovery)
        // Why: a stopped surface the host still publishes is re-created on activation, not ended.
        const surfaces = hostPaneSurfaces(snapshot, paneTabId, leafId)
        if (surfaces.some((surface) => surface.terminal !== exitedHandle)) {
          return false
        }
      }
      const resolved = await this.hostCalls.callForRecovery<{
        terminal?: RuntimeTerminalResolvePane
      }>('terminal.resolvePane', { paneKey: `${paneTabId}:${leafId}`, worktreeId })
      const pane = resolved.terminal
      return (
        pane?.handle === exitedHandle &&
        sameWhenBothKnown(pane.ptyId, exited.ptyId) &&
        sameWhenBothKnown(pane.incarnationId, exited.incarnationId)
      )
    } catch (error) {
      // Why: the host's own pane registry answering "no such pane" means nothing replaced it.
      if (runtimeTerminalErrorMessage(error).includes('terminal_not_found')) {
        return true
      }
      throw error
    }
  }
}
