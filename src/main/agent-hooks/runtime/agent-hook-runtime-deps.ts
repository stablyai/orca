import { agentHookHostSettings } from '../installation/agent-hook-host-settings'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { AgentStatusObservedPaneIdentities } from '../../runtime/terminal/identity/agent-status-observed-pane-identity'
import type { AgentHookServer } from '../server/agent-hook-server'
import { isAgentStatusHooksEnabled } from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'

type RuntimeDeps = NonNullable<ConstructorParameters<typeof OrcaRuntimeService>[2]>

export function agentHookRuntimeDeps(
  server: AgentHookServer,
  observedPaneIdentities: Pick<AgentStatusObservedPaneIdentities, 'read'>,
  getSettings: () => Parameters<typeof isAgentStatusHooksEnabled>[0]
) {
  return {
    // OSC-derived PTY status feeds the store read by worktree.ps and mobile projections.
    onTerminalAgentStatus: (event) => server.ingestTerminalStatus(event),
    onTerminalProgramStatusFacet: (event) => server.ingestProgramStatusFacet(event),
    onClaudeTerminalEvidence: (paneKey, evidence) =>
      server.observeClaudeTerminalEvidence(paneKey, evidence),
    getPaneAgentIdentity: (paneKey, savedRecord) => server.paneAgentIdentity(paneKey, savedRecord),
    getAgentStatusSnapshot: () =>
      server.getStatusSnapshot().flatMap((row) => {
        if (row.structuredHost) {
          return [row]
        }
        // Resume-only rows carry identity for recovery, never status.
        if (row.providerSessionOnly) {
          return []
        }
        const identity = server.paneAgentIdentity(row.paneKey)
        return identity && !identity.ended ? [identity.status] : []
      }),
    getAgentStatusSnapshotForPane: (paneKey) => server.getStatusSnapshotForPane(paneKey),
    getPublicAgentStatusSnapshotForPane: (paneKey: string, terminalHandle?: string | null) =>
      server.getPublicStatusSnapshotForPane(paneKey, terminalHandle),
    // Include resume identities so mobile can locate provider transcripts, including Pi sessions.
    getAgentProviderSessionSnapshot: (tabId) =>
      tabId === undefined
        ? server.getStatusSnapshot()
        : server.getProviderSessionSourceRowsForTab(tabId),
    getAgentProviderSessionRowsForPane: (paneKey: string, terminalHandle?: string | null) =>
      server.getStatusRowsForPaneOrHandle(paneKey, terminalHandle),
    getAgentProviderSessionRowsForSession: (agent, session) =>
      server.getProviderSessionSourceRowsForSession(agent, session),
    getAcceptedAgentReply: (paneKey, leadTurnKey) => server.getAcceptedReply(paneKey, leadTurnKey),
    subscribeAgentStatusRowChanges: (listener) =>
      server.subscribeStatusRowMutations(({ before, after }) => {
        const paneKey = after?.paneKey ?? before?.paneKey
        if (paneKey) {
          listener(paneKey)
        }
      }),
    subscribeAgentProviderSessionChanges: (listener) =>
      server.subscribeStatusRowMutations(({ before, after }) => {
        const paneKey = after?.paneKey ?? before?.paneKey
        if (
          !paneKey ||
          (before?.providerSession?.id === after?.providerSession?.id &&
            before?.providerSession?.key === after?.providerSession?.key &&
            before?.agentType === after?.agentType &&
            before?.providerSession?.transcriptPath === after?.providerSession?.transcriptPath)
        ) {
          return
        }
        listener(
          server
            .getStatusSnapshotForPane(paneKey)
            .flatMap((row) =>
              row.providerSession ? [{ paneKey, sessionId: row.providerSession.id }] : []
            )
        )
      }),
    // Use identity captured at observation; resolving now could attribute cached rows to a new process.
    readObservedAgentStatusPaneIdentity: (paneKey) => observedPaneIdentities.read(paneKey),
    // Structured chats publish here directly because they have no hooks.
    structuredAgentStatusSink: {
      withSavedStatusGroup: (visit) => server.withSavedStructuredStatusGroup(visit),
      publish: (summary, subject) => server.ingestStructuredStatus(summary, subject),
      forget: (subject) => server.dropStructuredStatus(subject),
      publishChildWork: (subject, evidence, provider, authority) =>
        server.structuredChildWork.ingest(subject, evidence, provider, authority),
      readChildWork: (subject) => server.structuredChildWork.views(subject),
      readChildWorkRecords: (subject) => server.structuredChildWork.records(subject),
      readChildWorkHandles: (subject) => server.structuredChildWork.handles(subject),
      readCommandDetail: (subject, childWorkId) =>
        server.structuredChildWork.commandDetail(subject, childWorkId)
    },
    readHookCliWriterObservation: (row) => server.readCliWriterObservation(row),
    // A command mark retires the pane's launch and proves an agent's exit, on every host.
    retireAgentHookCompatibilityAuthority: (paneKey, options) =>
      options?.userEnded !== undefined
        ? server.noteUserEndedAgent(paneKey, options.userEnded)
        : server.retireProcessAuthority(paneKey, options),
    retireUserClosedPaneResume: (paneKey) => server.retireUserClosedPaneResume(paneKey),
    retireClosedPaneAgentStatus: (paneKey) => {
      if (server.resolvePaneAuthorityOwner(paneKey) === paneKey) {
        server.retirePaneAuthority(paneKey, undefined, { emitCleared: true })
      }
    },
    checkHookAgentPresence: (paneKey, exitedSince, options) =>
      options?.settleForSleep
        ? server.settleExitProofForSleep(paneKey)
        : exitedSince === undefined
          ? server.checkAgentPresence(paneKey)
          : server.checkAgentPresenceSince(paneKey, exitedSince),
    reconcileAgentStatusForEndedProcess: (paneKeys, sleep) => {
      const keys = [...paneKeys]
      if (sleep) {
        for (const paneKey of keys) {
          server.settleTerminalPaneSleep(paneKey, sleep.ptyId, sleep.incarnationId)
        }
      }
      server.reconcileEndedProcessForPaneKeys(keys)
    },
    forgetHookAgentExit: (paneKeys) => {
      for (const paneKey of paneKeys) {
        server.forgetAgentExit(paneKey)
      }
    },
    dropAgentStatusForRemovedWorktree: (worktreeId, host) =>
      server.dropStatusEntriesForRemovedWorktree(worktreeId, host),
    buildAgentHookPtyEnv: () =>
      isAgentStatusHooksEnabled(agentHookHostSettings(getSettings(), false))
        ? server.buildPtyEnv()
        : {}
  } satisfies RuntimeDeps
}
