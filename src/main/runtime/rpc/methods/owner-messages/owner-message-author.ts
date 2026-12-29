import type { OwnerMessage } from '#shared/owner-messages/owner-message'
import type { OrchestrationCompatibilityEvidence } from '#shared/orchestration/orchestration-compatibility-evidence'
import { sessionCallerOf } from '../../../orchestration/addressing/orchestration-caller-identity'
import {
  lineageLiveSession,
  readAgentSessionRecordStore
} from '../../../orchestration/addressing/session-lineage/structured-session-lineage'
import type { OwnerMessageAuthor } from '../../../orchestration/db/owner-messages/owner-message-store'
import { probeAgentProcessPresence } from '#shared/agent-status/process/agent-process-presence-probe'
import { selectLatestAgentStatusRow } from '../../../workspaces/process-listing/runtime-hook-agent-row-selection'
import { InvalidArgumentError, type RpcContext } from '../../core'

const AGENTS_ONLY =
  'Only an agent Orca launched in a terminal pane or chat can write to its owner. Run this from inside that agent, not from a plain shell.'

export type AuthorContext = Pick<
  RpcContext,
  'runtime' | 'caller' | 'orchestrationCaller' | 'orchestrationCompatibilityEvidence'
>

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
  const proven = verifiedAskerOf(runtime, evidence)
  if (!proven) {
    throw new InvalidArgumentError(AGENTS_ONLY)
  }
  const identity = runtime.parts.agents.readPaneAgentIdentity(proven.paneKey, null)
  const owner = identity && !identity.ended ? identity.sessionOwner : undefined
  return {
    paneKey: proven.paneKey,
    processIncarnation: proven.processIncarnation,
    hostScope: JSON.stringify(proven.hostScope),
    worktreeId: runtime.parts.records.getTerminalWorktreeIdForPaneKey(proven.paneKey),
    orcaSessionId: null,
    agentProcess: owner && (await probeAgentProcessPresence(owner)) !== 'exited' ? owner : null
  }
}

function verifiedAskerOf(
  runtime: RpcContext['runtime'],
  evidence: OrchestrationCompatibilityEvidence | undefined
) {
  const verify = (claim: OrchestrationCompatibilityEvidence | undefined) =>
    runtime.parts.orchestration.verifyOrchestrationCompatibilityCaller(claim, {
      currentRuntimeLaunchSufficient: true
    })
  const paneKey = evidence?.paneKey?.trim()
  const handle = paneKey ? runtime.parts.records.getTerminalHandleForPaneKey(paneKey) : null
  return (
    verify(evidence) ??
    (evidence && handle && handle !== evidence.terminalHandle
      ? verify({ ...evidence, terminalHandle: handle })
      : null)
  )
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
