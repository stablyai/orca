// mcpServers.problems: the bots' check run by an agent's CLI over the host's MCP list, for a
// window's Settings or a chat's tray.
import { join } from 'node:path'
import type * as z from 'zod'
import type { BotToolProblem } from '../../../../shared/bot-tools'
import type { McpServerProblems } from '../../../../shared/rpc-contract/mcp-servers-params'
import { botToolProblems } from '../../../bots/bot-tools-host'
import { botToolsEpoch } from '../../../bots/bot-tools-revision'
import { codexCheckAdmission } from '../../../bots/bot-tools-codex-args'
import { MCP_HOST_LIST_RELAY_OWNER } from '../../../bots/tool-relay/bot-tool-relay'
import { joinHostListHealthCheck } from '../../../mcp-servers/mcp-host-list-health-checks'
import { mcpServerProblemTargets } from '../../../mcp-servers/mcp-host-list-launch'
import { mcpHostListFolder } from '../../../mcp-servers/mcp-host-list-folder'
import type { RpcContext } from '../core'
import { toolsHomeFor } from './bots-tools'
import { problemsClient } from './problems-client'

type Params = z.infer<typeof McpServerProblems>

/**
 * The problems of the host list's servers by id. One check per agent, scope, servers, list write
 * (epoch) and Codex Arguments at a time, so a request after an edit or an Arguments change never
 * joins a check of the old ones; the check runs with the Arguments it was admitted under, and the
 * answer names them (`checkBasis`). Read without waiting, so the request joins before a cancel
 * sent right after it can arrive. Ids come from the checked run's own read.
 */
export async function hostListProblems(
  params: Params,
  context: RpcContext
): Promise<{ problems: Record<string, BotToolProblem>; checkBasis?: string }> {
  const agent = params.agent ?? 'claude'
  const remote = params.scope === 'remote'
  const folder = mcpHostListFolder()
  // A chat's tray checks only its own servers, so it starts none it doesn't list.
  const only = params.ids ? new Set(params.ids) : null
  const admitted = codexCheckAdmission(agent, context.runtime.requireStore().getSettings())
  const key = [
    agent,
    remote ? 'remote' : 'all',
    only ? [...only].sort().join(',') : '*',
    botToolsEpoch(folder),
    admitted.checkBasis ?? ''
  ].join('\0')
  const problems = await joinHostListHealthCheck(
    key,
    problemsClient(context, params.requestId),
    context.signal,
    async (signal) => {
      const { ids, names } = await mcpServerProblemTargets(agent, only, folder)
      const home = await toolsHomeFor(context.runtime, agent, admitted.chatArgs, {
        botId: MCP_HOST_LIST_RELAY_OWNER,
        folder,
        signInFolder: join(folder, '.orca', 'sign-in'),
        otherBotFolders: []
      })
      const byName = await botToolProblems(home, { remote, signal, only: names })
      return Object.fromEntries(
        Object.entries(byName).flatMap(([name, problem]) => {
          const id = ids.get(name)
          return id ? [[id, problem] as const] : []
        })
      )
    }
  )
  return { problems, checkBasis: admitted.checkBasis }
}
