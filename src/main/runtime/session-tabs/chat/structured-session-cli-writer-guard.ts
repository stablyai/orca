import type { StructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { assertCliConversationWritersExited } from '../../agent-session/lifecycle/structured-agent-cli-writers'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { CLI_CONVERSATION_ADOPTING_AGENTS } from '../../../../shared/agent-session/view/structured-agent-cli-conversation-adoption'
import { recordConversationKey } from '../../../native-chat/conversation-adoption/structured-conversation-key'
import type { RuntimeConstructionDependencies } from '../../construction/runtime-construction-dependencies'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import type { TerminalIdentityReadContext } from '../../terminal/query/terminal-identity-read-context'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'

export type StructuredSessionCliWriterGuardHost = {
  getAgentProviderSessionRows(): AgentStatusIpcPayload[]
  readHookCliWriterObservation: NonNullable<
    RuntimeConstructionDependencies['readHookCliWriterObservation']
  >
  createTerminalIdentityReadContext(): TerminalIdentityReadContext
  getPtyForPane(
    paneKey: string,
    context: TerminalIdentityReadContext
  ): RuntimePtyWorktreeRecord | null
  getExistingOrchestrationDb(): OrchestrationDb | null
  issuePtyHandle(pty: RuntimePtyWorktreeRecord, context: TerminalIdentityReadContext): string
  getHandleForPane(paneKey: string): string | null
  getProcessIncarnation(handle: string, context: TerminalIdentityReadContext): string | null
}

/** Refuses a structured chat while a terminal may still be writing the same conversation. */
export class StructuredSessionCliWriterGuard {
  constructor(private readonly host: StructuredSessionCliWriterGuardHost) {}

  async assertChatAcquireAdmissible(record: AgentSessionRecord): Promise<void> {
    const head = record.providerHandleChain.at(-1)
    const key = head ? recordConversationKey(record, head) : null
    if (
      key?.id &&
      Object.values(CLI_CONVERSATION_ADOPTING_AGENTS).some((agents: readonly string[]) =>
        agents.includes(record.provider)
      )
    ) {
      await this.assertAdoptionWritersExited(record.provider, key.id)
    }
  }

  assertResumeWritersExited(
    agent: StructuredAgentId,
    resumeFrom: { providerSessionId: string; cliSource?: { paneKey: string } }
  ): Promise<void> {
    return this.assertAdoptionWritersExited(
      agent,
      resumeFrom.providerSessionId,
      undefined,
      resumeFrom.cliSource?.paneKey
    )
  }

  async assertAdoptionWritersExited(
    agent: StructuredAgentId,
    providerSessionId: string,
    closingPaneKeys?: readonly string[],
    sourcePaneKey?: string
  ): Promise<void> {
    let readContext: TerminalIdentityReadContext | undefined
    const terminalIdentityContext = () =>
      (readContext ??= this.host.createTerminalIdentityReadContext())
    await assertCliConversationWritersExited(
      {
        rows: () => this.host.getAgentProviderSessionRows(),
        observation: (row) => this.host.readHookCliWriterObservation(row),
        ptyResolver: () => {
          // One identity read for every key, rather than a scan of all terminals per key.
          const context = terminalIdentityContext()
          return (paneKey) => this.host.getPtyForPane(paneKey, context)?.ptyId ?? null
        },
        hasActiveWorkerDispatch: () => {
          let db: OrchestrationDb | null = null
          try {
            db = this.host.getExistingOrchestrationDb()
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
    context: TerminalIdentityReadContext
  ): boolean {
    try {
      const pty = this.host.getPtyForPane(paneKey, context)
      const resolvedPaneKey = pty?.paneKey ?? paneKey
      const handle = pty
        ? this.host.issuePtyHandle(pty, context)
        : this.host.getHandleForPane(resolvedPaneKey)
      const localDispatch = handle
        ? db.dispatchLookup.getActiveDispatchForTerminal(handle, resolvedPaneKey)
        : db.dispatchLookup.getActiveDispatchForPane(resolvedPaneKey)
      if (localDispatch) {
        return true
      }
      if (paneKey !== resolvedPaneKey && db.dispatchLookup.getActiveDispatchForPane(paneKey)) {
        return true
      }
      const attachment =
        db.remoteStops.findActiveRemoteAttachmentForPane(resolvedPaneKey) ??
        (paneKey !== resolvedPaneKey
          ? db.remoteStops.findActiveRemoteAttachmentForPane(paneKey)
          : undefined)
      if (!attachment) {
        return false
      }
      // Match observeRemoteWorkerExit: only a proven-current process fails the remote Dispatch on close.
      return db.remoteAuthority.isRemoteAttachmentProcessCurrent({
        dispatchId: attachment.dispatch_id,
        paneKey: attachment.pane_key ?? resolvedPaneKey,
        processIncarnation: handle ? this.host.getProcessIncarnation(handle, context) : null
      })
    } catch {
      return false
    }
  }
}
