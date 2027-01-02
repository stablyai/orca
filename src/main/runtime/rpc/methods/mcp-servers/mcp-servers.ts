// mcpServers.*: the host's own MCP server list, for any of the user's clients. Every change tells
// the other clients to re-read.
import { join } from 'node:path'
import type { McpHostList, McpServer } from '#shared/mcp-servers/mcp-servers'
import {
  McpServerAdd,
  McpServerConnect,
  McpServerProblems,
  McpServerProblemsCancel,
  McpServerSessions,
  McpServerSetAgentEnabled,
  McpServerSetEnabled,
  McpServerSetSharedProcess,
  McpServerSetWorkspaces,
  McpServerTarget,
  McpServerUpdate,
  McpServersList
} from '#shared/rpc-contract/mcp-servers-params'
import { botToolProblems } from '../../../../bots/tools/bot-tools-host'
import { listProjectBoundBotHomeKeys } from '../../../../bots/workspaces/bot-project-session-context'
import { botToolsEpoch } from '../../../../bots/tools/bot-tools-revision'
import {
  cancelHostListHealthChecks,
  joinHostListHealthCheck
} from '../../../../mcp-servers/mcp-host-list-health-checks'
import { resolveBotToolInput } from '../../../../bots/tools/bot-tool-details'
import { MCP_HOST_LIST_RELAY_OWNER } from '../../../../bots/tool-relay/bot-tool-relay'
import {
  readMcpHostList,
  mcpServerDetails,
  removeMcpServer,
  setMcpServerAgentEnabled,
  setMcpServerEnabled,
  setMcpServerSharedProcess,
  setMcpServerWorkspaces,
  updateMcpServer
} from '../../../../mcp-servers/mcp-host-list'
import { mcpServerProblemTargets } from '../../../../mcp-servers/mcp-host-list-launch'
import { addMcpServers } from '../../../../mcp-servers/mcp-host-list-add'
import { mcpHostListFolder } from '../../../../mcp-servers/mcp-host-list-folder'
import { withMcpAgentProblems } from '../../../../mcp-servers/mcp-agent-problems'
import { mcpServerConnection } from '../../../../mcp-servers/mcp-server-connection'
import { sharedMcpProcesses } from '../../../../mcp-servers/shared-process/shared-mcp-processes'
import { defineMethod, type RpcContext, notShared } from '../../core'
import { requirePersonInteractionCaller } from '../../callers/require-person-caller'
import { MCP_STALE_SESSIONS_METHOD } from './mcp-stale-sessions'
import { toolsHomeFor } from '../bots/tools/bots-tools'
import { problemsClient } from '../problems-client'
import { rememberClientWrite } from '../client-writes/client-write-answers'
import { mcpServersOfPaste } from '../../../../mcp-servers/mcp-server-paste'
import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

/** The list's last epoch told to clients: concurrent calls that see the same write tell them once. */
let announcedEpoch: number | null = null

/**
 * Runs `work`. A change (`true`) also tells every other client to re-read the list; `'written'`
 * does only when the list was written since the call began and no other call has told them of that
 * write yet, so work that wrote and then failed still tells them.
 */
export async function onHost<T>(
  context: RpcContext,
  work: () => Promise<T>,
  changes: boolean | 'written' = false
): Promise<T> {
  const folder = mcpHostListFolder()
  const epoch = botToolsEpoch(folder)
  let done = false
  try {
    const result = await work()
    done = true
    return result
  } finally {
    const now = botToolsEpoch(folder)
    const written = now !== epoch && now !== announcedEpoch
    if (changes === 'written' ? written : changes && done) {
      announcedEpoch = now
      context.runtime.parts.events.notifyMcpServersChanged()
      // A shared server removed, unshared or edited stops now, not on its next request.
      void sharedMcpProcesses.reconcile(folder).catch(() => {})
    }
  }
}

/** `onHost` for what only a person may change: the host's list and the agents' own MCP files. */
export async function changeOnHost<T>(
  context: RpcContext,
  work: () => Promise<T>,
  changes: true | 'written'
): Promise<T> {
  requirePersonInteractionCaller(context, 'change host MCP servers')
  return onHost(context, work, changes)
}

export const changed = (server: McpServer) => ({ server })

export const MCP_SERVER_METHODS = [
  defineMethod({
    name: 'mcpServers.list',
    ...notShared('workspace'),
    // A phone shows and edits the list of the host it names; gated on mcp-servers.v1.
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: McpServersList,
    handler: (_params, context): Promise<RpcResultByMethod['mcpServers.list']> =>
      onHost(context, async () => {
        const list = withMcpAgentProblems(await readMcpHostList())
        const projectBoundBotHomeKeys = listProjectBoundBotHomeKeys(context.runtime)
        return projectBoundBotHomeKeys.length > 0
          ? ({ ...list, projectBoundBotHomeKeys } satisfies AddedReplyField<
              McpHostList,
              'projectBoundBotHomeKeys'
            >)
          : list
      })
  }),
  defineMethod({
    name: 'mcpServers.add',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: McpServerAdd,
    handler: (params, context): Promise<RpcResultByMethod['mcpServers.add']> =>
      rememberClientWrite('mcpServers.add', params.clientWriteId, context, () =>
        changeOnHost(
          context,
          async () => {
            const given =
              'config' in params
                ? [resolveBotToolInput(params.config)]
                : mcpServersOfPaste(params.source, params.name)
            // A name the user gave is refused when taken; a paste's own names move to a free one.
            const nameGiven =
              'config' in params || (params.name !== undefined && given.length === 1)
            const servers = await addMcpServers(given, {
              nameGiven,
              // With a write id the caller can ask after a lost line, so the add outlives it.
              signal: params.clientWriteId ? undefined : context.signal,
              workspaces: params.workspaces
            })
            return { ...changed(servers[0]), servers }
          },
          'written'
        )
      )
  }),
  defineMethod({
    name: 'mcpServers.details',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: McpServerTarget,
    handler: (params, context): Promise<RpcResultByMethod['mcpServers.details']> =>
      onHost(context, () => mcpServerDetails(params.id))
  }),
  defineMethod({
    name: 'mcpServers.update',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: McpServerUpdate,
    handler: (params, context): Promise<RpcResultByMethod['mcpServers.update']> =>
      changeOnHost(
        context,
        async () =>
          changed(
            await updateMcpServer(params.id, params.version, params.config, {
              signal: context.signal
            })
          ),
        'written'
      )
  }),
  defineMethod({
    name: 'mcpServers.remove',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: McpServerTarget,
    handler: (params, context): Promise<RpcResultByMethod['mcpServers.remove']> =>
      changeOnHost(
        context,
        async () => {
          await removeMcpServer(params.id)
          return { removed: params.id }
        },
        'written'
      )
  }),
  defineMethod({
    name: 'mcpServers.problems',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: McpServerProblems,
    handler: (params, context): Promise<RpcResultByMethod['mcpServers.problems']> =>
      onHost(context, async () => {
        const agent = params.agent ?? 'claude'
        const remote = params.scope === 'remote'
        const folder = mcpHostListFolder()
        // A chat's tray checks only its own servers, so it starts none it doesn't list.
        const only = params.ids ? new Set(params.ids) : null
        // The bots' check, run by that agent's CLI over the host's list: one per agent, scope and list
        // write (epoch) at a time, so a request after an edit never joins a check of the old list. Read
        // without waiting, so the request joins before a cancel sent right after it can arrive.
        // Ids come from the checked run's own read, so a request that joins it gets that run's.
        const problems = await joinHostListHealthCheck(
          `${agent}\0${remote ? 'remote' : 'all'}\0${only ? [...only].sort().join(',') : '*'}\0${botToolsEpoch(folder)}`,
          problemsClient(context, params.requestId),
          context.signal,
          async (signal) => {
            const { ids, names } = await mcpServerProblemTargets(agent, only, folder)
            const home = await toolsHomeFor(context.runtime, agent, {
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
        return { problems }
      })
  }),
  defineMethod({
    // The asking window let go; the check's CLI and servers close once no other client waits on it.
    name: 'mcpServers.cancelProblems',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: McpServerProblemsCancel,
    handler: (params, context) =>
      onHost(context, async () => {
        cancelHostListHealthChecks(problemsClient(context, params.requestId))
        return { cancelled: true }
      })
  }),
  defineMethod({
    name: 'mcpServers.setEnabled',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: McpServerSetEnabled,
    handler: (params, context): Promise<RpcResultByMethod['mcpServers.setEnabled']> =>
      onHost(
        context,
        async () => changed(await setMcpServerEnabled(params.id, params.enabled)),
        'written'
      )
  }),
  defineMethod({
    name: 'mcpServers.setAgentEnabled',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: McpServerSetAgentEnabled,
    handler: (params, context): Promise<RpcResultByMethod['mcpServers.setAgentEnabled']> =>
      changeOnHost(
        context,
        async () =>
          changed(await setMcpServerAgentEnabled(params.id, params.agent, params.enabled)),
        'written'
      )
  }),
  defineMethod({
    name: 'mcpServers.setWorkspaces',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: McpServerSetWorkspaces,
    handler: (params, context): Promise<RpcResultByMethod['mcpServers.setWorkspaces']> =>
      changeOnHost(
        context,
        async () =>
          changed(
            await setMcpServerWorkspaces(params.id, params.workspaces, { base: params.base })
          ),
        'written'
      )
  }),
  defineMethod({
    name: 'mcpServers.setSharedProcess',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: McpServerSetSharedProcess,
    handler: (params, context): Promise<RpcResultByMethod['mcpServers.setSharedProcess']> =>
      changeOnHost(
        context,
        async () => changed(await setMcpServerSharedProcess(params.id, params.enabled)),
        'written'
      )
  }),
  defineMethod({
    // `orca mcp connect` in Grok's, Cursor's and Droid's own MCP files. The answer carries the
    // relay token or a command's secret env, so this host's own CLI is the only caller it serves.
    name: 'mcpServers.connect',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: McpServerConnect,
    handler: (params, context): Promise<RpcResultByMethod['mcpServers.connect']> =>
      onHost(context, () =>
        mcpServerConnection(context.runtime, {
          ...params,
          // The session Orca injected wins, so a read-only run can't pass as another by naming or omitting one.
          ...(context.orchestrationCompatibilityEvidence?.agentSessionId
            ? { callerSessionId: context.orchestrationCompatibilityEvidence.agentSessionId }
            : {}),
          ...(context.pairedDeviceId !== undefined
            ? { pairedDeviceId: context.pairedDeviceId }
            : {})
        })
      )
  }),
  MCP_STALE_SESSIONS_METHOD,
  defineMethod({
    name: 'mcpServers.sessions.restart',
    requires: ['unshownPlacement'],
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: McpServerSessions,
    handler: (_params, context): Promise<RpcResultByMethod['mcpServers.sessions.restart']> =>
      onHost(context, () => context.runtime.parts.usageLimits.mcpStaleTerminals.restartIdle())
  })
]
