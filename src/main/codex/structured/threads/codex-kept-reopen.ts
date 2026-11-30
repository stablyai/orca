import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import type { CodexJournalTranslator } from '../journal/codex-structured-journal-contracts'
import type { CodexSubagentExecutions } from '../background-work/codex-subagent-executions'
import type { StructuredAgentSessionHistoryJournal } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-journal-views'
import { openKeptCodexState, type KeptCodexSnapshot } from './codex-kept-snapshot'
import {
  readKeptCodexHelperTurns,
  rebuildKeptCodexHelpers,
  type CodexHelperCatchUp
} from './codex-kept-helper-rebuild'
import { seedKeptCodexCommandOutput, type KeptCodexSpawn } from './codex-kept-turn-ordinals'

/** What the chat's own catch-up saw of its helpers, for their rebuild. */
export type KeptCodexHelperLeads = {
  spawned: Map<string, KeptCodexSpawn>
  working: ReadonlyMap<string, string | null>
}

/**
 * A kept run's state at reopen: the agent's own snapshot, then (a shared server's run) each helper
 * rebuilt from Codex's history as the chat's thread was, its live frames claimed for the chat.
 * The snapshot's spawns are replaced by the rebuild's, which name each helper's real parent.
 */
export async function reopenKeptCodexState(input: {
  connection: Pick<CodexAppServerConnection, 'request' | 'relay'>
  translator: CodexJournalTranslator
  sessionId: string
  threadId: string
  journal: {
    reads: Pick<StructuredAgentSessionHistoryJournal['reads'], 'itemBody' | 'visitItems'>
  } | null
  timeoutMs: number
  /** Present for a run rebuilt from Codex: its helpers are rebuilt too. */
  helpers?: {
    leads: KeptCodexHelperLeads
    executions?: CodexSubagentExecutions
    catchUp: CodexHelperCatchUp
  }
  onError: (threadId: string, error: unknown) => void
}): Promise<KeptCodexSnapshot> {
  const kept = await openKeptCodexState({ ...input, chatKey: input.sessionId })
  const { helpers } = input
  if (!helpers) {
    return kept
  }
  const { helpers: rebuilt, spawns } = await rebuildKeptCodexHelpers({
    connection: input.connection,
    sessionId: input.sessionId,
    primaryThreadId: input.threadId,
    spawned: helpers.leads.spawned,
    followed: kept.spawns,
    working: helpers.leads.working,
    ...(helpers.executions ? { executions: helpers.executions } : {}),
    catchUp: helpers.catchUp,
    onError: input.onError
  })
  const read = new Set(kept.turns.map(({ threadId }) => threadId))
  const turns = await readKeptCodexHelperTurns({
    connection: input.connection,
    translator: input.translator,
    threadIds: rebuilt.filter((threadId) => !read.has(threadId)),
    timeoutMs: input.timeoutMs,
    onError: input.onError
  })
  await seedKeptCodexCommandOutput(input.translator, input.journal, turns)
  return { ...kept, turns: [...kept.turns, ...turns], spawns }
}
