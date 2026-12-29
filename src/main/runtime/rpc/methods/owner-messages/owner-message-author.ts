import type { OwnerMessage } from '#shared/owner-messages/owner-message'
import type { OrchestrationCompatibilityEvidence } from '#shared/orchestration/orchestration-compatibility-evidence'
import { sessionCallerOf } from '../../../orchestration/addressing/orchestration-caller-identity'
import {
  lineageLiveSession,
  readAgentSessionRecordStore
} from '../../../orchestration/addressing/session-lineage/structured-session-lineage'
import type { OwnerMessageAuthor } from '../../../orchestration/db/owner-messages/owner-message-store'
import { orchestrationHostScopeOf } from '../../../orchestration/terminal-authority/verify-orchestration-compatibility-caller'
import { selectLatestAgentStatusRow } from '../../../workspaces/process-listing/runtime-hook-agent-row-selection'
import { InvalidArgumentError, type RpcContext } from '../../core'

const AGENTS_ONLY =
  'Only an agent Orca launched in a terminal pane or chat can write to its owner. Run this from inside that agent, not from a plain shell.'

export type AuthorContext = Pick<
  RpcContext,
  'runtime' | 'caller' | 'orchestrationCaller' | 'orchestrationCompatibilityEvidence'
>

type TerminalAsker = { paneKey: string; processIncarnation: string; hostScope: string }

export async function authorOf(context: AuthorContext): Promise<OwnerMessageAuthor> {
  const session = sessionCallerOf(context.orchestrationCaller)
  if (session) {
    return {
      worktreeId: session.workspaceId,
      paneKey: session.paneKey,
      orcaSessionId: session.orcaSessionId,
      processIncarnation: null,
      hostScope: null,
      agentProcess: null
    }
  }
  const { runtime, orchestrationCompatibilityEvidence: evidence } = context
  const proven = runtime.parts.orchestration.verifyOrchestrationCompatibilityCaller(evidence, {
    currentRuntimeLaunchSufficient: true
  })
  const asker: TerminalAsker | null = proven
    ? {
        paneKey: proven.paneKey,
        processIncarnation: proven.processIncarnation,
        hostScope: JSON.stringify(proven.hostScope)
      }
    : restoredAskerOf(runtime, evidence)
  if (!asker) {
    throw new InvalidArgumentError(AGENTS_ONLY)
  }
  const identity = runtime.parts.agents.readPaneAgentIdentity(
    evidence?.paneKey ?? asker.paneKey,
    null
  )
  return {
    ...asker,
    worktreeId: runtime.parts.records.getTerminalWorktreeIdForPaneKey(asker.paneKey),
    orcaSessionId: null,
    agentProcess: identity && !identity.ended ? (identity.sessionOwner ?? null) : null
  }
}

function restoredAskerOf(
  runtime: RpcContext['runtime'],
  evidence: OrchestrationCompatibilityEvidence | undefined
): TerminalAsker | null {
  const paneKey = evidence?.paneKey?.trim()
  if (!paneKey || !evidence?.terminalHandle || !evidence.launchToken) {
    return null
  }
  const pty = runtime.parts.records.getPtyRecordForPaneKey(paneKey)
  const scope = pty ? orchestrationHostScopeOf(pty) : null
  const host = evidence.host
  const sameHost =
    scope?.kind === 'local'
      ? host === undefined
      : scope?.kind === 'wsl' && host?.kind === 'wsl' && host.distro === scope.distro
  return pty?.incarnationId && scope && sameHost
    ? {
        paneKey,
        processIncarnation: `${pty.ptyId}:${pty.incarnationId}`,
        hostScope: JSON.stringify(scope)
      }
    : null
}

export function writerOf(
  runtime: RpcContext['runtime'],
  { paneKey, orcaSessionId }: OwnerMessageAuthor
): Pick<OwnerMessage, 'agent' | 'model'> {
  if (orcaSessionId) {
    const store = readAgentSessionRecordStore()
    const record = store
      ? (lineageLiveSession(store, orcaSessionId) ?? store.getRecord(orcaSessionId))
      : null
    return { agent: record?.provider ?? null, model: record?.options?.model ?? null }
  }
  const handle = paneKey ? runtime.parts.records.getTerminalHandleForPaneKey(paneKey) : null
  const row = paneKey
    ? selectLatestAgentStatusRow({
        handles: new Set(handle ? [handle] : []),
        paneKey,
        hookRows: runtime.parts.agents.getAgentStatusRowsForPane(paneKey)
      })
    : null
  return { agent: row?.agentType ?? null, model: row?.model ?? null }
}
