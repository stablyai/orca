import { formatBotWorkList, type BotWorkListResult } from '#shared/bots/work/bot-work-list'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import type { CommandHandler } from '../dispatch/dispatch'
import { getPresentStringFlag } from '../arguments/flags'
import type { RuntimeClient } from '../runtime/client'
import {
  annotateOmittedHostScope,
  formatOmittedHosts,
  type ListingHostScopeWithSelectors
} from '../hosts/omitted-host-scope-selectors'
import { WORKTREE_PS_SINCE_READ_LIMIT } from '../workspaces/worktree-ps-recent'
import { readWorktreePsAcrossServers } from '../workspaces/worktree-ps-fleet'
import {
  agentStateWords,
  reportedStateWords,
  worktreePsOpenAgent
} from '../workspaces/worktree-ps-format'
import { printResult } from '../output/command-result-output'
import { callerChat } from '../automations/automation-caller-chat'
import { callBots, findBot } from './bot-client'

type WorkspacesUnder = Pick<BotWorkListResult, 'workspaces'> & {
  /** The computers those workspaces were read from, and the ones that didn't answer. */
  hostScope?: ListingHostScopeWithSelectors
}

/** The workspaces `worktree ps` shows under the bot: its workers' and the ones handed to it. */
async function workspacesUnder(
  client: RuntimeClient,
  botName: string,
  json: boolean
): Promise<WorkspacesUnder> {
  const ps = await readWorktreePsAcrossServers(client, {
    limit: WORKTREE_PS_SINCE_READ_LIMIT,
    ...(!json ? { includeAgentObservation: true } : {})
  })
    .then(async (read) => {
      await annotateOmittedHostScope(read.result, client.environmentSelector)
      return read
    })
    .catch(() => null)
  if (!ps) {
    return {}
  }
  const now = Date.now()
  const workspaces = ps.result.worktrees
    .filter((row) => row.bot === botName && !row.botHome)
    .map((row) => {
      const agent = worktreePsOpenAgent(row)
      const words = agent && (json ? agentStateWords(agent.state) : reportedStateWords(agent, now))
      return {
        id: row.worktreeId,
        name: row.displayName,
        agent: words ? `agent ${words}` : null
      }
    })
  return { workspaces, ...(ps.result.hostScope ? { hostScope: ps.result.hostScope } : {}) }
}

/** Names the paired servers whose workspaces are missing from the list; null when none are. */
function missingServersLine(scope: ListingHostScopeWithSelectors | undefined): string | null {
  const servers = (scope?.omittedHostIds ?? []).filter(
    (hostId) => parseExecutionHostId(hostId)?.kind === 'runtime'
  )
  return servers.length === 0
    ? null
    : `Not covered: ${formatOmittedHosts(servers, scope?.omittedHostSelectors)}. Workspaces under you there are not listed; \`worktree ps\` with that --environment shows them.`
}

export const BOT_WORK_HANDLERS: Record<string, CommandHandler> = {
  'bot work list': async ({ flags, client, json }) => {
    const selector = getPresentStringFlag(flags, 'bot')
    const botId = selector ? (await findBot(client, selector)).id : undefined
    const result = await callBots(client, 'bots.work.list', {
      ...callerChat(),
      ...(botId ? { botId } : {})
    })
    const under = await workspacesUnder(client, result.result.botName, json)
    printResult({ ...result, result: { ...result.result, ...under } }, json, (value) => {
      const missing = missingServersLine(value.hostScope)
      return `${formatBotWorkList(value, Date.now())}${missing ? `\n\n${missing}` : ''}`
    })
  },
  'bot work forget': async ({ client, json }) => {
    const result = await callBots<'bots.work.forget', Record<string, unknown>>(
      client,
      'bots.work.forget',
      callerChat()
    )
    printResult(result, json, (value) =>
      value.forgotten
        ? "Forgot this conversation's work; its next request starts fresh."
        : 'This conversation had no work to forget.'
    )
  }
}
