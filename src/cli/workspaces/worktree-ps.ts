// `orca worktree ps`: every workspace with its agents, or with --since only the recently active ones.
import type { RuntimeWorktreePsResult } from '#shared/worktree/catalog/runtime-worktree-contracts'
import type { BotRosterEntry } from '#shared/bot-roster'
import type { CommandHandler } from '../dispatch/dispatch'
import type { RuntimeClient } from '../runtime/client'
import { callerChat } from '../automations/automation-caller-chat'
import { getOptionalPositiveIntegerFlag } from '../arguments/flags'
import { formatWorktreePs, shortWorktreePsBranch } from './worktree-ps-format'
import { printResult } from '../output/command-result-output'
import {
  annotateOmittedHostScope,
  type WithAnnotatedHostScope
} from '../hosts/omitted-host-scope-selectors'
import { projectWorktreePsTerminalVerdict } from './worktree-ps-terminal-verdict'
import { readWorktreePsAcrossServers } from './worktree-ps-fleet'
import { annotatePsRows } from './worktree-address-annotation'
import {
  getOptionalDurationFlag,
  recentWorktreePs,
  WORKTREE_PS_SINCE_READ_LIMIT
} from './worktree-ps-recent'

export const runWorktreePs: CommandHandler = async ({ flags, client, json }) => {
  const since = getOptionalDurationFlag(flags, 'since')
  const limit = getOptionalPositiveIntegerFlag(flags, 'limit')
  const params = {
    // --since filters here, so it reads every row and caps after.
    limit: since === undefined ? limit : WORKTREE_PS_SINCE_READ_LIMIT,
    ...(!json ? { includeAgentObservation: true as const } : {}),
    ...(json && flags.has('agent-wait') ? { includeAgentWait: true as const } : {})
  }
  // The recent view is where a bot looks for work, so it reaches paired servers too.
  const result =
    since === undefined
      ? await client.call<WithAnnotatedHostScope<RuntimeWorktreePsResult>>('worktree.ps', params)
      : await readWorktreePsAcrossServers(client, params)
  await annotateOmittedHostScope(result.result, client.environmentSelector)
  const listed =
    since === undefined ? result.result : recentWorktreePs(result.result, Date.now() - since, limit)
  // Addresses name the client's own environment, so rows read across paired servers go without.
  const annotate =
    since === undefined
      ? await annotatePsRows(client, listed.worktrees)
      : <Row>(rows: Row[]): Row[] => rows
  const annotated = annotate(listed.worktrees)
  const worktrees = annotated.map((row) => {
    const projected = projectWorktreePsTerminalVerdict(row)
    if (!projected.branch?.startsWith('refs/heads/')) {
      return projected
    }
    return { ...projected, branch: shortWorktreePsBranch(projected.branch) }
  })
  // Whose area a workspace may already be: the other bots, beside the work they might own.
  const otherBots = since === undefined ? [] : await otherBotsOf(client, json)
  printResult(
    { ...result, result: { ...listed, worktrees, ...(otherBots.length ? { otherBots } : {}) } },
    json,
    () =>
      formatWorktreePs(
        { ...listed, worktrees: annotated },
        Date.now(),
        otherBots,
        since === undefined ? undefined : result.result.worktrees
      )
  )
}

async function otherBotsOf(client: RuntimeClient, json: boolean): Promise<BotRosterEntry[]> {
  // Text prints only names and purposes, so it skips reading every bot's chats; JSON keeps them.
  const roster = await client
    .call('bots.roster', { ...callerChat(), withoutChats: !json })
    .catch(() => null)
  return roster?.result.bots.filter((bot) => !bot.self) ?? []
}
