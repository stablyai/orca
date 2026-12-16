import type { AutomationRunUsage } from '../../../shared/automations/history/automation-run'
import { splitWorktreeIdForFilesystem } from '../../../shared/worktree/id'
import {
  chatAccountHome,
  chatProviderSessionIds,
  knownUsage,
  unavailableAgentUsage,
  windowEnd,
  type AgentWindowUsageInput
} from './agent-window-usage-core'
import {
  clineSessionsDirs,
  findClineSessionsInWorktree,
  readClineSessionUsage,
  type ClineWindowUsage
} from './cline-session-usage'

function clineUsage(
  sums: readonly ClineWindowUsage[],
  providerSessionId: string | null
): AutomationRunUsage {
  const total = (key: 'inputTokens' | 'cacheReadTokens' | 'cacheWriteTokens' | 'outputTokens') =>
    sums.reduce((sum, usage) => sum + usage[key], 0)
  const cacheRead = total('cacheReadTokens')
  const cacheWrite = total('cacheWriteTokens')
  return knownUsage('cline', sums.at(-1)?.model ?? null, providerSessionId, {
    // Cline's input is the whole prompt; stored uncached like the other providers'.
    input: Math.max(total('inputTokens') - cacheRead - cacheWrite, 0),
    cacheRead,
    cacheWrite,
    output: total('outputTokens')
  })
}

/** Cline writes each response's tokens to its session's messages file. A chat names its sessions;
 *  a terminal run is matched to the one session started in its worktree during the window. */
export async function clineWindowUsage(input: AgentWindowUsageInput): Promise<AutomationRunUsage> {
  const { startedAt, completedAt } = input
  const unknown = (reason: AutomationRunUsage['unavailableReason'], message: string) =>
    unavailableAgentUsage(Date.now(), 'cline', reason, message)
  if (startedAt === null || completedAt === null) {
    return unknown('no_matching_session', 'This Cline run has no start or end time.')
  }
  const to = windowEnd(input, completedAt)
  const dirs = clineSessionsDirs(chatAccountHome(input.chatSessionId, 'CLINE_DIR'))
  const chatIds = chatProviderSessionIds(input.chatSessionId, 'cline')
  const worktreePath = input.worktreeId
    ? splitWorktreeIdForFilesystem(input.worktreeId)?.worktreePath
    : undefined
  if (chatIds.length === 0 && (input.chatSessionId || !worktreePath)) {
    return unknown('no_matching_session', 'This Cline run names no session Orca can read.')
  }
  const ids =
    chatIds.length > 0
      ? chatIds
      : await findClineSessionsInWorktree(worktreePath ?? '', startedAt, to, dirs)
  const read = await Promise.all(ids.map((id) => readClineSessionUsage(id, startedAt, to, dirs)))
  // Two terminal sessions in one worktree with responses in the window, or one unreadable beside
  // another: either could be this run's.
  if (chatIds.length === 0 && read.filter((sum) => sum === null || sum.responses > 0).length > 1) {
    return unknown(
      'ambiguous_session',
      'More than one Cline session ran in this worktree during the run.'
    )
  }
  // Each read stays paired with its session, so the usage names the one that contributed.
  const found = ids.flatMap((id, index): { id: string; sum: ClineWindowUsage }[] => {
    const sum = read[index]
    return sum && sum.responses > 0 ? [{ id, sum }] : []
  })
  return found.length === 0
    ? unknown('no_matching_session', 'No Cline responses matched this window.')
    : clineUsage(
        found.map(({ sum }) => sum),
        found.at(-1)?.id ?? null
      )
}
