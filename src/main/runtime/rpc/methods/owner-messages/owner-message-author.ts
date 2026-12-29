import type { OwnerMessage, OwnerMessageAuthor } from '#shared/owner-messages/owner-message'
import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import { sessionCallerOf } from '../../../orchestration/addressing/orchestration-caller-identity'
import {
  lineageLiveSession,
  readAgentSessionRecordStore
} from '../../../orchestration/addressing/session-lineage/structured-session-lineage'
import { selectLatestAgentStatusRow } from '../../../workspaces/process-listing/runtime-hook-agent-row-selection'
import { InvalidArgumentError, type RpcContext } from '../../core'
import { handTypedAgentOf } from './hand-typed-agent-caller'

const AGENTS_ONLY =
  'Only an agent running in an Orca terminal pane or chat on this computer can write to its owner: one Orca launched, or one typed into an Orca terminal on macOS or Linux, calling orca itself. Run this from inside that agent, not from a plain shell.'

type AuthorContext = Pick<
  RpcContext,
  'runtime' | 'caller' | 'orchestrationCaller' | 'orchestrationCompatibilityEvidence'
>

export type VerifiedAuthor = {
  author: OwnerMessageAuthor
  handTypedAgent: TerminalAgent | null
}

/** The agent the host verified, never a name the request carries. */
export async function authorOf(
  context: AuthorContext,
  callerPid: number | undefined
): Promise<VerifiedAuthor> {
  const session = sessionCallerOf(context.orchestrationCaller)
  if (session) {
    return {
      author: {
        worktreeId: session.workspaceId,
        paneKey: session.paneKey,
        orcaSessionId: session.orcaSessionId
      },
      handTypedAgent: null
    }
  }
  const { orchestration, records } = context.runtime.parts
  const launched = orchestration.verifyOrchestrationCompatibilityCaller(
    context.orchestrationCompatibilityEvidence,
    { currentRuntimeLaunchSufficient: true }
  )
  const handTyped = launched?.paneKey ? null : await handTypedAgentOf(context, callerPid)
  const paneKey = launched?.paneKey ?? handTyped?.paneKey
  if (!paneKey) {
    throw new InvalidArgumentError(AGENTS_ONLY)
  }
  return {
    author: {
      worktreeId: records.getTerminalWorktreeIdForPaneKey(paneKey),
      paneKey,
      orcaSessionId: null
    },
    handTypedAgent: handTyped?.agent.agent ?? null
  }
}

type Writer = Pick<OwnerMessage, 'agent' | 'model'>

/** The agent and model behind the author as it writes; display only. */
export function writerOf(
  runtime: RpcContext['runtime'],
  { author, handTypedAgent }: VerifiedAuthor
): Writer {
  if (author.orcaSessionId) {
    const store = readAgentSessionRecordStore()
    const record = store
      ? (lineageLiveSession(store, author.orcaSessionId) ?? store.getRecord(author.orcaSessionId))
      : null
    return { agent: record?.provider ?? null, model: record?.options?.model ?? null }
  }
  const { paneKey } = author
  const handle = paneKey ? runtime.parts.records.getTerminalHandleForPaneKey(paneKey) : null
  const row = paneKey
    ? selectLatestAgentStatusRow({
        handles: new Set(handle ? [handle] : []),
        paneKey,
        hookRows: runtime.parts.agents.getAgentStatusRowsForPane(paneKey)
      })
    : null
  const agent = handTypedAgent ?? row?.agentType ?? null
  return { agent, model: row && row.agentType === agent ? (row.model ?? null) : null }
}
