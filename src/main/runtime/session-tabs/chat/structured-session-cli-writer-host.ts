import {
  terminalLaunchFacts,
  type TerminalLaunchResult
} from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { StructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { assertCliConversationWritersExited } from '../../agent-session/lifecycle/structured-agent-cli-writers'
import { agentProviderSessionsEqual } from '../../../../shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import type {
  AgentStatusIpcPayload,
  RefusedPaneResume
} from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { isEquivalentPaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { mainSurfacesPtysForPane } from '../../terminal/surface/main-terminal-surfaces'
import { refusesPaneResume } from '../../../agent-hooks/server/pane-agent-identity'
import type { EnrichedAgentHookEventPayload } from '../../../agent-hooks/server/server-types'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { CLI_CONVERSATION_ADOPTING_AGENTS } from '../../../../shared/agent-session/view/structured-agent-cli-conversation-adoption'
import { recordConversationKey } from '../../../native-chat/conversation-adoption/structured-conversation-key'
import type { StructuredAgentCliSourceRoute } from '../../../native-chat/conversation-adoption/structured-agent-cli-source'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { OrcaRuntimeWithGetWorktreePs } from '../../workspaces/process-listing/workspace-process-listing'

export abstract class OrcaRuntimeWithStructuredSessionCliWriterHost extends OrcaRuntimeWithGetWorktreePs {
  getStructuredAgentCliSourceRoute(source: {
    workspaceId: string
    paneKey: string
  }): StructuredAgentCliSourceRoute {
    const pty = this.getPtyRecordForPaneKey(source.paneKey)
    if (!pty) {
      return 'unknown'
    }
    const pane = this.resolveTerminalPane(source.paneKey, source.workspaceId)
    if (pane.ptyId !== pty.ptyId || pty.worktreeId !== source.workspaceId) {
      return 'unknown'
    }
    return pty.connectionId ||
      pty.isWsl ||
      pty.wslDistro ||
      pane.executionHostId !== LOCAL_EXECUTION_HOST_ID
      ? 'unsupported'
      : 'native-local'
  }

  rememberSavedTerminalLaunchResult(ptyId: string, result: TerminalLaunchResult): void {
    const pty = this.ptysById.get(ptyId)
    if (pty && result.savedResumeDecision) {
      pty.savedTerminalLaunchResult = {
        incarnationId: pty.incarnationId,
        launchConfig: pty.launchConfig,
        launchToken: pty.launchToken,
        result: terminalLaunchFacts(result)
      }
    }
  }

  getTerminalLaunchResult(ptyId: string): TerminalLaunchResult | undefined {
    const pty = this.ptysById.get(ptyId)
    const saved = pty?.savedTerminalLaunchResult
    if (!pty) {
      return undefined
    }
    return terminalLaunchFacts({
      ...(saved?.incarnationId === pty.incarnationId &&
      saved.launchConfig === pty.launchConfig &&
      saved.launchToken === pty.launchToken
        ? saved.result
        : {}),
      launchAgent: pty.launchAgent ?? undefined,
      launchToken: pty.launchToken ?? undefined,
      launchConfig: pty.launchConfig ?? undefined
    })
  }

  /** Whether another local pane's terminal may still run this conversation. */
  async mayRunInAnotherTerminal(session: RefusedPaneResume, ownPaneKey: string): Promise<boolean> {
    const rows = this.getAgentRowsForProviderSession(session.agent, session.providerSession).filter(
      (row) =>
        !row.connectionId &&
        !row.structuredHost &&
        !row.paneSleep &&
        !isEquivalentPaneKey(row.paneKey, ownPaneKey)
    )
    const held = await Promise.all(rows.map((row) => this.terminalMayRunRowSession(row, session)))
    return held.includes(true)
  }

  /** The terminal decides, not the row, which outlives its agent. */
  private async terminalMayRunRowSession(
    row: AgentStatusIpcPayload,
    session: RefusedPaneResume
  ): Promise<boolean> {
    const pty = this.getPtyRecordForPaneKey(row.paneKey)
    // The saved layout names a surviving terminal before its pane reattaches after a restart.
    const ptyId = pty?.ptyId ?? mainSurfacesPtysForPane(this, row.paneKey)?.[0]
    if (!ptyId) {
      return false
    }
    const startedAt = this.terminalRunFacts.readProcessStartedAt(ptyId, pty?.incarnationId)
    const describesReplacedProcess =
      startedAt !== null && (row.evidenceObservedAt ?? row.receivedAt) < startedAt
    const resumed = this.getTerminalLaunchResult(ptyId)?.savedResumeDecision
    if (
      describesReplacedProcess &&
      !(
        resumed?.verdict === 'admitted' &&
        // A pane whose user quit its agent came back as a plain shell, whatever was admitted.
        !refusesPaneResume(this.readPaneAgentIdentity(row.paneKey)) &&
        resumed.agent === session.agent &&
        agentProviderSessionsEqual(session.agent, resumed.providerSession, session.providerSession)
      )
    ) {
      return false
    }
    if ((await this.ptyController?.probePtyLiveness?.(ptyId)) === false) {
      return false
    }
    // Until the resumed agent reports, a probe would find its predecessor gone and end this pane's agent.
    if (describesReplacedProcess) {
      return true
    }
    const presence = await this.checkHookAgentPresenceFn?.(row.paneKey, 0).catch(() => null)
    return presence !== 'exited'
  }

  /** A local hook that names its agent process supersedes the launch result saved for this PTY. */
  clearSavedTerminalLaunchOnAgentHook(event: EnrichedAgentHookEventPayload): void {
    const pty = this.getPtyRecordForPaneKey(event.paneKey)
    if (
      pty &&
      event.connectionId === null &&
      !event.structuredHost &&
      event.agentPresence?.process
    ) {
      delete pty.savedTerminalLaunchResult
    }
  }

  protected async assertStructuredChatAcquireAdmissible(record: AgentSessionRecord): Promise<void> {
    const head = record.providerHandleChain.at(-1)
    const key = head ? recordConversationKey(record, head) : null
    if (
      key?.id &&
      Object.values(CLI_CONVERSATION_ADOPTING_AGENTS).some((agents: readonly string[]) =>
        agents.includes(record.provider)
      )
    ) {
      await this.assertStructuredAdoptionTerminalWritersExited(record.provider, key.id)
    }
  }

  assertStructuredResumeTerminalWritersExited(
    agent: StructuredAgentId,
    resumeFrom: { providerSessionId: string; cliSource?: { paneKey: string } }
  ): Promise<void> {
    return this.assertStructuredAdoptionTerminalWritersExited(
      agent,
      resumeFrom.providerSessionId,
      undefined,
      resumeFrom.cliSource?.paneKey
    )
  }

  async assertStructuredAdoptionTerminalWritersExited(
    agent: StructuredAgentId,
    providerSessionId: string,
    closingPaneKeys?: readonly string[],
    sourcePaneKey?: string
  ): Promise<void> {
    let readContext:
      | ReturnType<OrcaRuntimeWithGetWorktreePs['createTerminalIdentityReadContext']>
      | undefined
    const terminalIdentityContext = () => (readContext ??= this.createTerminalIdentityReadContext())
    await assertCliConversationWritersExited(
      {
        rows: () => this.getAgentProviderSessionRows(),
        observation: (row) => this.readHookCliWriterObservationFn?.(row) ?? null,
        ptyResolver: () => {
          // One identity read for every key, rather than a scan of all terminals per key.
          const context = terminalIdentityContext()
          return (paneKey) => this.getPtyRecordForPaneKey(paneKey, context)?.ptyId ?? null
        },
        hasActiveWorkerDispatch: () => {
          let db: OrchestrationDb | null = null
          try {
            db = this.getExistingOrchestrationDb()
          } catch {
            // A damaged orchestration DB must not block ordinary chats from starting.
            return () => false
          }
          if (!db) {
            return () => false
          }
          const context = terminalIdentityContext()
          return (paneKey) => this.paneHasActiveWorkerDispatch(db, paneKey, context)
        }
      },
      agent,
      providerSessionId,
      closingPaneKeys,
      sourcePaneKey
    )
  }

  private paneHasActiveWorkerDispatch(
    db: OrchestrationDb,
    paneKey: string,
    context: ReturnType<OrcaRuntimeWithGetWorktreePs['createTerminalIdentityReadContext']>
  ): boolean {
    try {
      const pty = this.getPtyRecordForPaneKey(paneKey, context)
      const resolvedPaneKey = pty?.paneKey ?? paneKey
      const handle = pty
        ? this.issuePtyHandle(pty, context)
        : this.getTerminalHandleForPaneKey(resolvedPaneKey)
      const localDispatch = handle
        ? db.getActiveDispatchForTerminal(handle, resolvedPaneKey)
        : db.getActiveDispatchForPane(resolvedPaneKey)
      if (localDispatch) {
        return true
      }
      if (paneKey !== resolvedPaneKey && db.getActiveDispatchForPane(paneKey)) {
        return true
      }
      const attachment =
        db.findActiveRemoteAttachmentForPane(resolvedPaneKey) ??
        (paneKey !== resolvedPaneKey ? db.findActiveRemoteAttachmentForPane(paneKey) : undefined)
      if (!attachment) {
        return false
      }
      // Match observeRemoteWorkerExit: only a proven-current process fails the remote Dispatch on close.
      return db.isRemoteAttachmentProcessCurrent({
        dispatchId: attachment.dispatch_id,
        paneKey: attachment.pane_key ?? resolvedPaneKey,
        processIncarnation: handle ? this.getTerminalProcessIncarnation(handle, context) : null
      })
    } catch {
      return false
    }
  }
}
