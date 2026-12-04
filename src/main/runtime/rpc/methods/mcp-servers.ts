// mcpServers.*: the host's own MCP server list, for any of the user's clients. Every change tells
// the other clients to re-read.
import type { McpServer } from '../../../../shared/mcp-servers/mcp-servers'
import {
  McpServerAdd,
  McpServerAgentFilesAllow,
  McpServerConnect,
  McpServerDiscover,
  McpServerImport,
  McpServerMove,
  McpServerProblems,
  McpServerProblemsCancel,
  McpServerSessions,
  McpServerSetAgentEnabled,
  McpServerSetSharedProcess,
  McpServerSetWorkspaces,
  McpServerTarget,
  McpServerUpdate,
  McpServersList
} from '../../../../shared/rpc-contract/mcp-servers-params'
import { cancelHostListHealthChecks } from '../../../mcp-servers/mcp-host-list-health-checks'
import { botToolsEpoch } from '../../../bots/bot-tools-revision'
import { hostListProblems } from './mcp-servers-problems'
import { codexCheckAdmission } from '../../../bots/bot-tools-codex-args'
import { resolveBotToolInput } from '../../../bots/bot-tool-details'
import {
  readMcpHostList,
  setMcpAgentFileAllowed,
  mcpServerDetails,
  removeMcpServer,
  setMcpServerAgentEnabled,
  setMcpServerSharedProcess,
  setMcpServerWorkspaces,
  updateMcpServer
} from '../../../mcp-servers/mcp-host-list'
import { addMcpServers } from '../../../mcp-servers/mcp-host-list-add'
import { mcpHostListFolder } from '../../../mcp-servers/mcp-host-list-folder'
import { withMcpAgentProblems } from '../../../mcp-servers/mcp-agent-problems'
import { mcpServerConnection } from '../../../mcp-servers/mcp-server-connection'
import { problemsClient } from './problems-client'
import { sharedMcpProcesses } from '../../../mcp-servers/shared-process/shared-mcp-processes'
import { defineMethod, type RpcContext, notShared } from '../core'
import { mcpServersOfPaste } from '../../../mcp-servers/mcp-server-paste'
import {
  agentMcpImportHost,
  copyAgentMcpServer,
  importAgentMcpServer,
  listAgentMcpServers,
  moveAgentMcpServer
} from './mcp-servers-import'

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
      context.runtime.notifyMcpServersChanged()
      // A shared server removed, unshared or edited stops now, not on its next request.
      void sharedMcpProcesses.reconcile(folder).catch(() => {})
    }
  }
}

export const changed = (server: McpServer) => ({ server })

export const MCP_SERVER_METHODS = [
  defineMethod({
    name: 'mcpServers.list',
    ...notShared('workspace'),
    params: McpServersList,
    handler: (_params, context) =>
      onHost(context, async () => ({
        ...withMcpAgentProblems(await readMcpHostList()),
        // The settings a Codex check runs under now, so a client whose shown check names others
        // knows it is old even when no change notice reached it (a relayed phone).
        checkBasis: codexCheckAdmission('codex', context.runtime.requireStore().getSettings())
          .checkBasis
      }))
  }),
  defineMethod({
    name: 'mcpServers.add',
    ...notShared('workspace'),
    params: McpServerAdd,
    handler: (params, context) =>
      onHost(
        context,
        async () => {
          const given =
            'config' in params
              ? [resolveBotToolInput(params.config)]
              : mcpServersOfPaste(params.source, params.name)
          // A name the user gave is refused when taken; a paste's own names move to a free one.
          const nameGiven = 'config' in params || (params.name !== undefined && given.length === 1)
          const servers = await addMcpServers(given, {
            nameGiven,
            signal: context.signal,
            workspaces: params.workspaces
          })
          return { ...changed(servers[0]), servers }
        },
        'written'
      )
  }),
  defineMethod({
    name: 'mcpServers.details',
    ...notShared('workspace'),
    params: McpServerTarget,
    handler: (params, context) => onHost(context, () => mcpServerDetails(params.id))
  }),
  defineMethod({
    name: 'mcpServers.update',
    ...notShared('workspace'),
    params: McpServerUpdate,
    handler: (params, context) =>
      onHost(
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
    params: McpServerTarget,
    handler: (params, context) =>
      onHost(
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
    params: McpServerProblems,
    handler: (params, context) => onHost(context, () => hostListProblems(params, context))
  }),
  defineMethod({
    // The asking window let go; the check's CLI and servers close once no other client waits on it.
    name: 'mcpServers.cancelProblems',
    ...notShared('workspace'),
    params: McpServerProblemsCancel,
    handler: (params, context) =>
      onHost(context, async () => {
        cancelHostListHealthChecks(problemsClient(context, params.requestId))
        return { cancelled: true }
      })
  }),
  defineMethod({
    name: 'mcpServers.setAgentEnabled',
    ...notShared('workspace'),
    params: McpServerSetAgentEnabled,
    handler: (params, context) =>
      onHost(
        context,
        async () =>
          changed(await setMcpServerAgentEnabled(params.id, params.agent, params.enabled)),
        'written'
      )
  }),
  defineMethod({
    name: 'mcpServers.setWorkspaces',
    ...notShared('workspace'),
    params: McpServerSetWorkspaces,
    handler: (params, context) =>
      onHost(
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
    params: McpServerSetSharedProcess,
    handler: (params, context) =>
      onHost(
        context,
        async () => changed(await setMcpServerSharedProcess(params.id, params.enabled)),
        'written'
      )
  }),
  defineMethod({
    name: 'mcpServers.discover',
    ...notShared('workspace'),
    params: McpServerDiscover,
    handler: (_params, context) =>
      onHost(context, async () => ({
        servers: await listAgentMcpServers(agentMcpImportHost(context.runtime))
      }))
  }),
  defineMethod({
    name: 'mcpServers.move',
    ...notShared('workspace'),
    params: McpServerMove,
    handler: (params, context) =>
      onHost(context, () => importAgentMcpServer(context, params, moveAgentMcpServer), true)
  }),
  defineMethod({
    name: 'mcpServers.copy',
    ...notShared('workspace'),
    params: McpServerImport,
    handler: (params, context) =>
      onHost(context, () => importAgentMcpServer(context, params, copyAgentMcpServer), 'written')
  }),
  defineMethod({
    name: 'mcpServers.agentFiles.allow',
    ...notShared('workspace'),
    params: McpServerAgentFilesAllow,
    handler: (params, context) =>
      onHost(
        context,
        async () => ({ agentFiles: await setMcpAgentFileAllowed(params.agent, params.allowed) }),
        'written'
      )
  }),
  defineMethod({
    // `orca mcp connect` in Grok's, Cursor's and Droid's own MCP files. The answer carries the
    // relay token or a command's secret env, so this host's own CLI is the only caller it serves.
    name: 'mcpServers.connect',
    ...notShared('workspace'),
    params: McpServerConnect,
    handler: (params, context) =>
      onHost(context, () =>
        mcpServerConnection(context.runtime, {
          ...params,
          ...(context.pairedDeviceId !== undefined
            ? { pairedDeviceId: context.pairedDeviceId }
            : {})
        })
      )
  }),
  defineMethod({
    name: 'mcpServers.sessions.stale',
    // Terminals that outlived the host's restart count only once it has taken them back.
    requires: ['unshownPlacement'],
    ...notShared('workspace'),
    params: McpServerSessions,
    handler: (_params, context) => onHost(context, () => context.runtime.countMcpStaleTerminals())
  }),
  defineMethod({
    name: 'mcpServers.sessions.restart',
    requires: ['unshownPlacement'],
    ...notShared('workspace'),
    params: McpServerSessions,
    handler: (_params, context) => onHost(context, () => context.runtime.restartMcpStaleTerminals())
  })
]
