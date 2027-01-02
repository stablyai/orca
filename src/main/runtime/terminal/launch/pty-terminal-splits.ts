import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { physicalWorkspaceOf } from '#shared/workspace/identity/person-workspace-key'
import { randomUUID } from 'node:crypto'
import { teammateTerminalStart } from '../../session-tabs/person/teammate-workspace-surfaces'
import { runtimeSplitPlacement } from '../layout/runtime-terminal-spawn-placement'
import { spawnInAdmittedPane, withdrawRuntimePane } from './runtime-pane-admission'
import { recordPtySurface } from '../surface/pty-recorded-surface-topology'
import { resolveLaunchCommandPaneAgent } from './runtime-agent-launch-resolution'
import { recordFreshLaunch } from './launch-evidence'
import { readLiveTerminalFolder } from './live-terminal-folder'
import { customCliAgentIdFromEnv } from '#shared/agent-launch/custom-cli-agents'
import { awaitTerminalLaunchPaint } from '../input/terminal-command-paint-record'
import { windowOwns } from '../../session-tabs/person/person-workspace-target'
import { ownerSurfacing } from './terminal-presentation'
import type { TerminalCreateOptions } from './terminal-create-options'
import type { TerminalPaneSplitSource } from '#shared/feature-education/feature-education-telemetry'
import type { RuntimePtyController } from '../lifecycle/runtime-pty-controller-contract'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RuntimeNotifier } from '../../client/events/runtime-notifier-contract'
import type { ResolveTerminalLaunchScope } from './terminal-workspace-launch-target'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type { PtyPane } from '../surface/pty-pane-query'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { TerminalStarts } from './terminal-starts'
import type { TerminalSplitSources } from './terminal-split-sources'
import type { PairedRendererTerminals } from '../../session-tabs/restoration/paired-renderer-terminals'
import type { Worktree } from '#shared/worktree/types'
import type { RuntimeTerminalSplit } from '#shared/terminal/runtime/runtime-terminal-contracts'

// Rejected splits need only a quick teardown verdict before fallback kill; unreachable hosts must not stall rejection.
const REJECTED_SPLIT_PTY_STOP_TIMEOUT_MS = 2_000

export type TerminalSplitOptions = Pick<TerminalCreateOptions, 'terminalImageViewerSupported'> & {
  direction?: 'horizontal' | 'vertical'
  equalize?: boolean
  command?: string
  env?: Record<string, string>
  envToDelete?: string[]
  activate?: boolean
  // Why: same split as createTerminal — adopt the pane without revealing its
  // workspace, for splits the user never asked to see.
  surfaceOwner?: false
  telemetrySource?: TerminalPaneSplitSource
  /** The user's own act (a CLI or window split); without it a stopped WSL distro holds the start. */
  wslUserAct?: true
  /** The new terminal's handle, drawn by a caller that must know it before the process starts. */
  preAllocatedHandle?: string
}

type PtyTerminalSplitsHost = {
  getPtyController(): RuntimePtyController | null
  getStore(): RuntimeStore | null
  getNotifier(): Pick<RuntimeNotifier, 'revealTerminalSession'> | null
  resolveLaunchScope: ResolveTerminalLaunchScope
  createHandle(): string
  paneOfPty(pty: RuntimePtyWorktreeRecord): PtyPane
  watchLaunchComposer(ptyId: string, agent: TuiAgent | null): void
}

type PtyTerminalSplitStarts = TerminalStarts & {
  splitSources: TerminalSplitSources
  pairedRendererTerminals: PairedRendererTerminals
}

type SpawnResult = Awaited<ReturnType<typeof spawnInAdmittedPane>>
type SplitSource = NonNullable<ReturnType<TerminalSplitSources['resolve']>>

/** Whether the pane still holds the terminal the split started from; a saved source must still be saved. */
function isSameSource(source: SplitSource, current: SplitSource | null): boolean {
  const incarnationId = source.liveIncarnationId ?? source.persistedIncarnationId
  return (
    current !== null &&
    (current.persisted || !source.persisted) &&
    (incarnationId === null ||
      (current.liveIncarnationId ?? current.persistedIncarnationId) === incarnationId)
  )
}

/** What the saved pane must still hold when the new process is bound beside it; nothing for an unsaved one. */
function expectedSourceBinding(
  source: SplitSource,
  pane: { tabId: string; leafId: string; ptyId: string }
): Pick<Parameters<typeof spawnInAdmittedPane>[2], 'expectedSourceBinding'> {
  if (!source.persisted) {
    return {}
  }
  return {
    expectedSourceBinding: {
      ...(source.persistedWorktreeId ? { worktreeId: source.persistedWorktreeId } : {}),
      ...pane,
      // Persisted maps cannot match live-only incarnations; isSameSource fences those separately.
      ...(source.persistedIncarnationId ? { incarnationId: source.persistedIncarnationId } : {})
    }
  }
}

/** Splits a running terminal named by its handle, whoever owns its tab; undoes the split if its source moved meanwhile. */
export class PtyTerminalSplits {
  constructor(
    private readonly host: PtyTerminalSplitsHost,
    private readonly starts: PtyTerminalSplitStarts
  ) {}

  async split(
    pty: RuntimePtyWorktreeRecord,
    opts: TerminalSplitOptions = {},
    createdWorktree?: Worktree
  ): Promise<RuntimeTerminalSplit> {
    if (!this.host.getPtyController()?.spawn) {
      throw new Error('runtime_unavailable')
    }
    if (!pty.connected) {
      throw new Error('terminal_exited')
    }
    const recorded = this.host.paneOfPty(pty)
    const parsedPaneKey = parsePaneKey(recorded.paneKey ?? '')
    const parentTabId = recorded.tabId?.trim()
    if (!parentTabId || !parsedPaneKey) {
      throw new Error('terminal_handle_stale')
    }
    const direction = opts.direction ?? 'horizontal'
    // A teammate's terminal splits in their own workspace; it runs in the Home, as its source does.
    const list = pty.worktreeId
    const workspace = await this.host.resolveLaunchScope(
      `id:${physicalWorkspaceOf(pty.worktreeId)}`,
      createdWorktree,
      { wslUserAct: opts.wslUserAct === true }
    )
    const cwd =
      (await readLiveTerminalFolder(this.host.getPtyController(), pty.ptyId)) || workspace.path
    await this.starts.launches.checkFreshStart(workspace, cwd, parentTabId, {
      command: opts.command
    })
    const resolveSource = (): SplitSource | null =>
      this.starts.splitSources.resolve(list, parentTabId, parsedPaneKey.leafId, pty.ptyId)
    const sourceAuthority = resolveSource()
    if (!sourceAuthority) {
      throw new Error('terminal_split_source_not_found')
    }
    const leafId = randomUUID()
    const preAllocatedHandle = opts.preAllocatedHandle ?? this.host.createHandle()
    const splitArgs: Parameters<typeof spawnInAdmittedPane>[2] = {
      // A window-owned split has no size of its own until the window lays it out.
      ...this.starts.inputs.firstPaneSize({
        workspaceId: workspace.id,
        tabId: parentTabId,
        leafId
      }),
      cwd,
      command: opts.command,
      commandDelivery: 'provider',
      env: this.starts.inputs.splitEnv(workspace, opts.env),
      envToDelete: opts.envToDelete,
      connectionId: workspace.connectionId,
      worktreeId: list,
      resolvedWorkspace: workspace,
      ...(opts.wslUserAct ? { wslUserAct: true } : {}),
      preAllocatedHandle,
      tabId: parentTabId,
      leafId,
      persistHostSessionBinding: true,
      ...teammateTerminalStart(list),
      equalize: opts.equalize,
      ...(opts.equalize ? { splitRollback: {} } : {}),
      placement: runtimeSplitPlacement(parsedPaneKey.leafId, direction),
      // Views mounting the pane from main's frame attach, never spawn.
      ...this.starts.paneStarts.spawnArgs({}),
      ...expectedSourceBinding(sourceAuthority, {
        tabId: parentTabId,
        leafId: parsedPaneKey.leafId,
        ptyId: pty.ptyId
      })
    }
    const controller = this.host.getPtyController()
    if (!controller?.spawn) {
      throw new Error('runtime_unavailable')
    }
    const launchStart = this.starts.launchRecords.startNow()
    const result = await spawnInAdmittedPane(this.host.getStore(), controller, splitArgs)
    this.starts.spawned.bind(result, preAllocatedHandle, list, workspace.connectionId)
    const createdPty = this.starts.spawned.record(result.id)
    if (createdPty) {
      this.recordSplitPty(createdPty, pty, { result, opts, launchStart })
    }

    // A teammate's own terminal splits in their workspace alone, which no window shows.
    const windowShowsSource = windowOwns(pty.worktreeId)
    const revealSplit = async (): Promise<void> => {
      if (!windowShowsSource) {
        return
      }
      await this.host.getNotifier()?.revealTerminalSession(workspace.id, {
        ptyId: result.id,
        title: null,
        activate: opts.activate !== false,
        ...(opts.activate === false ? { presentation: 'background' } : {}),
        ...ownerSurfacing(opts.surfaceOwner !== false),
        tabId: parentTabId,
        leafId,
        splitFromLeafId: parsedPaneKey.leafId,
        splitDirection: direction,
        equalizeSplit: opts.equalize,
        splitTelemetrySource: opts.telemetrySource
      })
    }

    try {
      const revalidateSourceAuthority = (): void => {
        if (!isSameSource(sourceAuthority, resolveSource())) {
          throw new Error('terminal_split_source_not_found')
        }
      }
      revalidateSourceAuthority()
      // No window shows a teammate's own workspace.
      if (!sourceAuthority.persisted && windowOwns(list)) {
        await revealSplit()
        // Retirement emits a non-final pane exit and unmounts only the new pane; closing by tabId would also drop the source sibling.
        revalidateSourceAuthority()
      }
      if (createdPty) {
        this.starts.sessionTabs.publish(list, createdPty, {
          tabId: parentTabId,
          leafId,
          title: null,
          activate: opts.activate !== false,
          split: { splitFromLeafId: parsedPaneKey.leafId, direction, equalize: opts.equalize }
        })
      }
    } catch (error) {
      this.starts.pairedRendererTerminals.setOwned(result.id, false)
      let stopped = false
      try {
        stopped =
          (await this.host.getPtyController()?.stopAndWait?.(result.id, {
            deadlineMs: Date.now() + REJECTED_SPLIT_PTY_STOP_TIMEOUT_MS
          })) ?? false
      } catch {
        // Best effort; the kill below still runs and the original split authority error still throws.
      }
      this.retireRejectedPty(result, stopped)
      await withdrawRuntimePane(this.host.getStore(), splitArgs)
      throw error
    }
    const committedSourceAuthority = sourceAuthority.persisted
      ? this.starts.splitSources.resolve(workspace.id, parentTabId, parsedPaneKey.leafId, pty.ptyId)
      : null
    if (committedSourceAuthority?.persisted && !committedSourceAuthority.rendererRunsOtherPty) {
      // Reveal only projects an already durable main commit; failure cannot undo it, and lagging window graphs cannot gate it (STA-9417).
      void revealSplit().catch(() => undefined)
    }

    return {
      handle: this.starts.spawned.issueHandle(createdPty ?? pty),
      tabId: parentTabId,
      paneRuntimeId: -1,
      leafId
    }
  }

  /** Gives the new terminal's record what its start and the terminal it was split from say about it. */
  private recordSplitPty(
    createdPty: RuntimePtyWorktreeRecord,
    source: RuntimePtyWorktreeRecord,
    start: {
      result: SpawnResult
      opts: TerminalSplitOptions
      launchStart: ReturnType<TerminalStarts['launchRecords']['startNow']>
    }
  ): void {
    const { result, opts, launchStart } = start
    recordPtySurface(this.starts.identity, createdPty)
    createdPty.runtimeSessionOwned = source.runtimeSessionOwned
    createdPty.launchCommandAgent = resolveLaunchCommandPaneAgent(opts.command)
    if (!result.isReattach) {
      recordFreshLaunch(createdPty)
      this.starts.launchRecords.recordCustomCli(
        createdPty,
        customCliAgentIdFromEnv(opts.env),
        launchStart
      )
      awaitTerminalLaunchPaint(createdPty, opts.command)
    }
    this.host.watchLaunchComposer(result.id, createdPty.launchCommandAgent)
    this.starts.pairedRendererTerminals.setOwned(
      createdPty.ptyId,
      this.starts.pairedRendererTerminals.ptyIds.has(source.ptyId)
    )
  }

  /** Ends the process of a refused split for good, by force when it did not stop. */
  private retireRejectedPty(result: SpawnResult, stopped: boolean): void {
    if (!stopped) {
      try {
        this.host.getPtyController()?.kill(result.id)
      } catch {
        // Best-effort cleanup; retirement below still runs and the original error still throws.
      }
    }
    try {
      this.host.getPtyController()?.retireRejectedPty?.(result.id, stopped, result.incarnationId)
    } catch {
      // Best-effort cleanup; preserve the original split authority error.
    }
  }
}
