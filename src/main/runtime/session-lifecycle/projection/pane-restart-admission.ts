import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { replacedPaneBindingState } from '../../../persistence/loading-store/terminal-bindings/replaced-pane-binding'
import type { AutomaticSwitchTerminalPane } from '../../../providers/accounts/automatic-switch-adapter'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { conversationAgentOf } from '#shared/agent-session/lifecycle/resume/custom-agent-resume'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { isRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import { isLocalLivePty } from '../../terminal/identity/terminal-pane-account-match'
import type { RuntimePtyController } from '../../terminal/lifecycle/runtime-pty-controller-contract'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { paneStartKey } from '../../terminal/recovery/restored-pane-start'
import type { PtyPane, PtyPaneSource } from '../../terminal/surface/pty-pane-query'
import type { RuntimeTerminalViewSubscribers } from '../../terminal/view/runtime-terminal-view-subscribers'
import type { AgentPaneRestartResult } from './restart-agent-pane-types'
import type { AgentSessionResumeClaims } from './agent-session-resume-claims'
import type { PaneRestartCommands } from './pane-restart-commands'
import type { ProviderSessionHolders } from './provider-session-holders'
import { indexedPaneBinding } from './stored-pane-binding'

type CodexRestart = {
  pty: RuntimePtyWorktreeRecord
  result: Promise<AgentPaneRestartResult | null>
}

type PaneRestartAdmissionHost = {
  readonly terminals: {
    get(ptyId: string): RuntimePtyWorktreeRecord | undefined
    paneOf(pty: PtyPaneSource | null | undefined): PtyPane
  }
  readonly viewSubscribers: Pick<
    RuntimeTerminalViewSubscribers,
    'everyRemoteViewFollowsHostRespawn'
  >
  readonly resumeClaims: AgentSessionResumeClaims
  readonly sessionHolders: ProviderSessionHolders
  readonly commands: PaneRestartCommands
  getStore(): RuntimeStore | null
  getPtyController(): RuntimePtyController | null
  getWorkspaceSession(worktreeId: string): WorkspaceSessionState | null
  getAgentStatusRowsForPane(paneKey: string): readonly AgentStatusIpcPayload[]
}

/** Whether a pane's agent may be restarted in place, and why not. */
export class PaneRestartAdmission {
  /** Only local Codex restarts accept a joining Restart press. */
  readonly restarting = new Map<string, CodexRestart | null>()

  reserve<T extends AgentPaneRestartResult | null>(
    key: string,
    pty: RuntimePtyWorktreeRecord | null,
    run: () => Promise<T>
  ): Promise<T> {
    const pending = Promise.withResolvers<T>()
    this.restarting.set(key, pty ? { pty, result: pending.promise } : null)
    pending.resolve(run().finally(() => this.restarting.delete(key)))
    return pending.promise
  }

  constructor(private readonly host: PaneRestartAdmissionHost) {}

  refusalBeforeStop(
    pty: RuntimePtyWorktreeRecord
  ): 'viewer_cannot_follow' | 'saved_layout_differs' | 'shared_session' | null {
    if (!this.host.viewSubscribers.everyRemoteViewFollowsHostRespawn(pty.ptyId)) {
      return 'viewer_cannot_follow'
    }
    const recorded = this.host.terminals.paneOf(pty)
    const rows = recorded.paneKey ? this.host.getAgentStatusRowsForPane(recorded.paneKey) : []
    if (
      rows.some(
        (row) =>
          conversationAgentOf(row.agentType, row.harness) === 'claude' &&
          row.executionHost === 'shared'
      )
    ) {
      return 'shared_session'
    }
    const leafId = parsePaneKey(recorded.paneKey ?? '')?.leafId
    const saved = this.host.getStore()?.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID)
    const taken =
      saved !== undefined &&
      recorded.tabId !== null &&
      leafId !== undefined &&
      replacedPaneBindingState(saved, {
        worktreeId: pty.worktreeId,
        tabId: recorded.tabId,
        leafId,
        ptyId: pty.ptyId
      }) === 'taken'
    return taken ? 'saved_layout_differs' : null
  }

  inspect(ptyId: string, manual: boolean) {
    const pty = this.host.terminals.get(ptyId)
    const recorded = this.host.terminals.paneOf(pty)
    const pane = parsePaneKey(recorded.paneKey ?? '')
    const tabId = recorded.tabId
    if (
      !pty?.connected ||
      pty.connectionId !== null ||
      isRemoteRuntimePtyId(ptyId) ||
      !pane ||
      !tabId
    ) {
      return { ok: false, reason: 'not_local' } as const
    }
    if (!this.host.viewSubscribers.everyRemoteViewFollowsHostRespawn(ptyId)) {
      return { ok: false, reason: 'viewer_cannot_follow' } as const
    }
    const { leafId } = pane
    const paneRef = { worktreeId: pty.worktreeId, tabId, leafId }
    const key = paneStartKey(paneRef)
    const ptyController = this.host.getPtyController()
    if (!ptyController?.stopAndWait) {
      return { ok: false, reason: manual ? 'restart_unavailable' : 'busy' } as const
    }
    if (this.restarting.has(key)) {
      return { ok: false, reason: manual ? 'restart_in_progress' : 'busy' } as const
    }
    return { ok: true, pty, paneRef, key, ptyController } as const
  }

  async manualRefusal(
    { agent, pty, paneKey, session }: AutomaticSwitchTerminalPane,
    listing?: object
  ): Promise<string | null> {
    const incarnationId = pty.incarnationId ?? null
    const pane = parsePaneKey(paneKey)
    if (!pane || !session) {
      return 'not_local'
    }
    const ptyController = this.host.getPtyController()
    if (
      !ptyController?.stopAndWait ||
      (agent === 'codex' && !ptyController.prepareCodexAccountRestart)
    ) {
      return 'restart_unavailable'
    }
    const { tabId, leafId } = pane
    const { worktreeId } = pty
    const resumed = { agent, providerSession: session }
    const refusal = () => {
      const live = this.host.terminals.get(pty.ptyId)
      const recorded = this.host.terminals.paneOf(live)
      if (
        !isLocalLivePty(live) ||
        (live.incarnationId ?? null) !== incarnationId ||
        isRemoteRuntimePtyId(pty.ptyId) ||
        !recorded.tabId ||
        recorded.paneKey !== paneKey
      ) {
        return 'not_local'
      }
      if (!this.host.viewSubscribers.everyRemoteViewFollowsHostRespawn(pty.ptyId)) {
        return 'viewer_cannot_follow'
      }
      const ref = { worktreeId, tabId, leafId }
      const local = this.host.getStore()?.getWorkspaceSession('local')
      const localBinding = local?.terminalLayoutsByTabId?.[tabId]?.ptyIdsByLeafId?.[leafId]
      return (localBinding && indexedPaneBinding(ref, local) !== pty.ptyId) ||
        indexedPaneBinding(ref, this.host.getWorkspaceSession(worktreeId), this.host.getStore()) !==
          pty.ptyId
        ? 'saved_layout_differs'
        : this.restarting.has(paneStartKey(ref))
          ? 'restart_in_progress'
          : this.host.resumeClaims.isHeld(resumed)
            ? 'resume_in_progress'
            : null
    }
    const rejected = refusal()
    if (rejected) {
      return rejected
    }
    if (!(await this.host.commands.resolve(pty, resumed, true))) {
      return 'no_resume_command'
    }
    const busy = await this.host.sessionHolders
      .isLiveInAnotherPane(resumed, paneKey, undefined, listing)
      .catch(() => true)
    return refusal() ?? (busy ? 'busy' : null)
  }
}
