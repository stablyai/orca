import {
  agentSessionMcpFailureMessage,
  type AgentSessionMcpResult
} from '../../../../../../shared/agent-session/options/protocol/agent-session-mcp'
import { mcpServerWorkspaceKeyOf } from '../../../../../../shared/mcp-servers/mcp-servers'
import { botOfHomeWorkspace } from '../../../../../../shared/bots/workspaces/bot-homes'
import { resolveBotMcpWorkspaceKey } from '../../../../../bots/workspaces/bot-project-session-context'
import { defineMethod } from '../../../core'
import {
  refuseRemovedOrcaReconnect,
  withOrcaMcpChanges,
  withOrcaMcpSource
} from '../../../../../mcp-servers/session-host-mcp-delivery'
import {
  readRunningOrcaMcpMeta,
  withKnownSessionMcpServers
} from '../../../../../mcp-servers/session-mcp-at-rest'
import { chatPassiveReadFolder } from '../../../../agent-session/records/agent-session-passive-read-folder'
import { requireInstalledStructuredHost } from '../creation/structured-agent-session-gate'
import { AgentSessionMcpParams } from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-mcp-params'

export const STRUCTURED_AGENT_SESSION_MCP_METHODS = [
  defineMethod({
    name: 'agentSession.mcp',
    permission: 'workspace',
    share: 'not-shared',
    // The `/mcp` sheet; phones offer it where the host advertises agent-session.mcp.v1.
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: AgentSessionMcpParams,
    // MCP management talks to the running agent directly, outside the conversation's mutation queue.
    handler: async ({ sessionId, operation }, ctx): Promise<AgentSessionMcpResult> => {
      const host = await requireInstalledStructuredHost(ctx, sessionId)
      const saved = host.deps.store.getRecord(sessionId)
      const manage = saved && host.deps.agents.registration(saved.provider)?.adapter.manageMcp
      const isBot = saved != null && host.deps.isBotHome?.(saved.location.workspaceId) === true
      // Orca lists what it knows of a chat's servers where its agent can't; a bot's chat gets its
      // own tools too, which only its launch reads.
      const knows = saved != null && !isBot
      if (!saved || (!manage && !knows)) {
        return { status: 'unsupported' }
      }
      // Read before the agent answers: one that starts meanwhile lists Orca's servers itself.
      // While a start flight is still opening its process, don't probe cold (Codex would spawn a
      // second app-server without the chat's Orca servers) — treat it as resting until it attaches.
      const starting = host.reads?.agentStarting(sessionId) === true
      const running = host.reads.agentRunning(sessionId) && !starting
      // An agent at rest is managed on the account its next turn launches on, as /usage reads it.
      const accountHome = await host.deps.launchAccountHome?.(saved).catch(() => null)
      const record = accountHome ? { ...saved, accountHome } : saved
      // Only a running chat keeps servers Orca changed since its launch (a bot's too, when it takes
      // the host's list); one at rest reads the list.
      const changes = running
        ? ((await host.deps.launchTools?.hostChanges?.(sessionId).catch(() => null)) ?? undefined)
        : undefined
      const refused =
        operation.action === 'reconnect' && changes
          ? refuseRemovedOrcaReconnect(sessionId, operation.server, changes)
          : null
      const workspaceKey = isBot
        ? resolveBotMcpWorkspaceKey(
            botOfHomeWorkspace(ctx.runtime.parts.bots.records.list(), saved.location.workspaceId),
            ctx.runtime
          )
        : mcpServerWorkspaceKeyOf(saved.location.workspaceId)
      const answer: AgentSessionMcpResult = refused
        ? refused
        : starting && operation.action === 'status'
          ? { status: 'not-running' }
          : manage
            ? await manage(record, operation).then(
                async (result) => {
                  const orcaMeta = await readRunningOrcaMcpMeta(
                    sessionId,
                    saved.provider,
                    workspaceKey,
                    result
                  ).catch(() => undefined)
                  return withOrcaMcpSource(sessionId, result, orcaMeta)
                },
                (error: unknown) => ({
                  status: 'failed',
                  message: agentSessionMcpFailureMessage(error)
                })
              )
            : { status: 'unsupported' }
      if (!knows) {
        return withOrcaMcpChanges(answer, changes)
      }
      const known = await withKnownSessionMcpServers(answer, {
        sessionId,
        agent: saved.provider,
        workspaceId: saved.location.workspaceId,
        cwd: () =>
          chatPassiveReadFolder(saved, async (id) => {
            const folder = await host.deps.resolveWorkspacePath?.(id)
            if (!folder) {
              throw new Error('the chat has no known folder')
            }
            return folder
          }).catch(() => null),
        accountHome: record.accountHome,
        running,
        manages: manage !== undefined
      })
      return withOrcaMcpChanges(known, changes)
    }
  })
]
