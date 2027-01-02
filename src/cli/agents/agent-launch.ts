import type { CommandHandler } from '../dispatch/dispatch'
import {
  callAgentLaunch,
  formatAgentLaunch,
  getAgentLaunchCapabilities,
  parseCliAgent,
  readCliAgentLaunch,
  readCliCustomAcpLaunch,
  readCliCustomCliLaunch,
  readCliLaunchSurface
} from './agent-launch-request'
import {
  normalizeCustomAcpAgents,
  resolveCustomAcpAgentSelector
} from '#shared/acp/custom-acp-agents'
import {
  normalizeCustomCliAgents,
  resolveCustomCliAgentSelector
} from '#shared/agent-launch/custom-cli-agents'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import {
  agentSessionStartRefusalParts,
  agentSessionWriteNoticeEnglish
} from '#shared/agent-session/failures/agent-session-refusal-notice'
import {
  agentSessionRefusalFailure,
  readAgentSessionErrorRefusal
} from '#shared/agent-session/failures/agent-session-write-failure'
import {
  AGENT_LAUNCH_CUSTOM_ACP_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_CUSTOM_CLI_RUNTIME_CAPABILITY
} from '#shared/agent-launch/contracts/agent-launch-runtime-capability'
import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import { getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError, RuntimeRpcFailureError } from '../runtime/connection/types'
import {
  getRequiredWorktreeSelector,
  resolveCurrentWorktreeSelector
} from '../workspace-selection/workspace-selector'

type CustomAgentEntry = { id: string; name: string }

function matchCustomAgentTarget(
  acpAgents: readonly CustomAgentEntry[],
  cliAgents: readonly CustomAgentEntry[],
  rawAgent: string,
  remote: boolean
): 'acp' | 'cli' {
  let acp = resolveCustomAcpAgentSelector(acpAgents, rawAgent, false)
  let cli = resolveCustomCliAgentSelector(cliAgents, rawAgent, false)
  // Fold only when neither list matches as typed, so a folded match cannot clash with a typed one.
  if (!acp.ok && !acp.ambiguous && !cli.ok && !cli.ambiguous) {
    acp = resolveCustomAcpAgentSelector(acpAgents, rawAgent)
    cli = resolveCustomCliAgentSelector(cliAgents, rawAgent)
  }
  if (acp.ok && cli.ok) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Agent "${rawAgent}" matches both a custom CLI agent (${cli.entry.id}) and a custom ACP agent (${acp.entry.id}). Pass --surface terminal or --surface chat.`
    )
  }
  const selector = rawAgent.trim()
  const acpAmbiguous = !acp.ok && Boolean(acp.ambiguous)
  const cliAmbiguous = !cli.ok && Boolean(cli.ambiguous)
  if (acp.ok && (acp.entry.id === selector || !cliAmbiguous)) {
    return 'acp'
  }
  if (cli.ok && (cli.entry.id === selector || !acpAmbiguous)) {
    return 'cli'
  }
  if (!acp.ok && acp.ambiguous) {
    throw new RuntimeClientError('invalid_argument', acp.error)
  }
  if (!cli.ok && cli.ambiguous) {
    throw new RuntimeClientError('invalid_argument', cli.error)
  }
  throw new RuntimeClientError(
    'invalid_argument',
    remote
      ? `Unknown agent "${rawAgent}" on the workspace host (not a built-in, custom CLI, or custom ACP agent). Pass a built-in agent id or configure a custom agent in Settings → Agents on that host.`
      : `Unknown agent "${rawAgent}" on this host (not a built-in, custom CLI, or custom ACP agent). Pass a built-in agent id or configure a custom agent in Settings → Agents.`
  )
}

async function resolveCustomAgentTarget(
  client: RuntimeClient,
  rawAgent: string,
  worktree: string
): Promise<'acp' | 'cli'> {
  if (!client.isRemote) {
    try {
      const { customAcpAgents, customCliAgents, remote } = (
        await client.call('customAgent.list', { worktree })
      ).result
      return matchCustomAgentTarget(customAcpAgents, customCliAgents, rawAgent, remote)
    } catch (error) {
      if (!isMethodMissing(error, HOSTS_BEFORE.v1_4_330)) {
        throw error
      }
    }
  }
  const { settings } = (await client.call('settings.get')).result
  return matchCustomAgentTarget(
    normalizeCustomAcpAgents(settings.customAcpAgents),
    normalizeCustomCliAgents(settings.customCliAgents),
    rawAgent,
    false
  )
}

/** Words a refused chat launch; the code and data are unchanged, and older hosts' bare codes stay. */
function explainChatLaunchRefusal(error: unknown): unknown {
  const refusal = readAgentSessionErrorRefusal(error)
  if (!refusal || !(error instanceof RuntimeRpcFailureError)) {
    return error
  }
  // Without details the host named no cause (a wrong --worktree, say); the words would only advise a new chat.
  if (refusal.code === 'structured_agent_session_unsupported' && !refusal.details) {
    return error
  }
  const message = agentSessionWriteNoticeEnglish(
    // The chat may exist, so never say it could not start: a caller would launch a second one.
    refusal.code === 'agent_session_operation_unknown'
      ? ['outcomeUnknown']
      : agentSessionStartRefusalParts(agentSessionRefusalFailure(refusal))
  )
  return new RuntimeRpcFailureError({
    ...error.response,
    error: { ...error.response.error, message }
  })
}

export const AGENT_LAUNCH_HANDLERS: Record<string, CommandHandler> = {
  'agent launch': async ({ flags, client, cwd, json, rawArgs }) => {
    const rawAgent = getRequiredStringFlag(flags, 'agent')
    if (!isTuiAgent(rawAgent)) {
      const surface = readCliLaunchSurface(flags)
      if (client.isRemote && !flags.has('worktree')) {
        throw new RuntimeClientError(
          'invalid_argument',
          'Remote agent launch requires --worktree because the client cwd cannot identify a server worktree. Run `orca worktree ps --environment <host> --json` and pass --worktree id:<worktreeId>.'
        )
      }
      if (surface === 'chat') {
        readCliCustomAcpLaunch(flags)
      } else if (surface === 'terminal') {
        readCliCustomCliLaunch(flags)
      } else if (flags.has('retry-launch')) {
        throw new RuntimeClientError(
          'invalid_argument',
          '--retry-launch is not supported for custom agents.'
        )
      }
      const capabilities = await getAgentLaunchCapabilities(client)
      const hasCustomAcp = Boolean(
        capabilities?.includes(AGENT_LAUNCH_CUSTOM_ACP_RUNTIME_CAPABILITY)
      )
      const selector = flags.get('worktree')
      const current = selector === undefined || selector === 'active' || selector === 'current'
      const resolveWorktree = () =>
        current
          ? resolveCurrentWorktreeSelector(cwd, client)
          : getRequiredWorktreeSelector(flags, 'worktree', cwd, client)
      let resolvedWorktree: string | undefined
      let target: 'acp' | 'cli'
      if (surface === 'chat') {
        target = 'acp'
      } else if (surface === 'terminal' || !hasCustomAcp) {
        target = 'cli'
      } else {
        resolvedWorktree = await resolveWorktree()
        target = await resolveCustomAgentTarget(client, rawAgent, resolvedWorktree)
      }
      if (target === 'acp') {
        const { prompt, model, effort } = readCliCustomAcpLaunch(flags)
        if (!hasCustomAcp) {
          throw new RuntimeClientError(
            'incompatible_runtime',
            'This Orca host cannot launch custom ACP agents from the CLI. Update Orca on the execution host.'
          )
        }
        const worktree = resolvedWorktree ?? (await resolveWorktree())
        const reply = await client
          .call('customAcpAgent.launch', {
            agent: rawAgent,
            worktree,
            ...(prompt !== undefined ? { prompt } : {}),
            ...(model !== undefined ? { model } : {}),
            ...(effort !== undefined ? { effort } : {}),
            presentation: flags.get('focus') === true ? 'focused' : 'background'
          })
          .catch((error: unknown) => {
            throw explainChatLaunchRefusal(error)
          })
        const summary = {
          customAgentId: reply.result.customAgentId,
          name: reply.result.customAgentName,
          sessionId: reply.result.sessionId,
          handle: reply.result.handle,
          tabId: reply.result.tabId,
          worktreeId: reply.result.worktreeId,
          surface: 'chat' as const,
          ...(reply.result.promptDelivered !== undefined
            ? { promptDelivered: reply.result.promptDelivered }
            : {})
        }
        printResult(
          { ...reply, result: summary },
          json,
          (value) =>
            `Started custom ACP agent ${value.name} (${value.customAgentId}) in chat ${value.sessionId}.`
        )
        return
      }
      const { prompt } = readCliCustomCliLaunch(flags)
      if (!capabilities?.includes(AGENT_LAUNCH_CUSTOM_CLI_RUNTIME_CAPABILITY)) {
        throw new RuntimeClientError(
          'incompatible_runtime',
          'This Orca host cannot launch custom CLI agents from the CLI. Update Orca on the execution host.'
        )
      }
      const worktree = resolvedWorktree ?? (await resolveWorktree())
      const reply = await client.call('customCliAgent.launch', {
        agent: rawAgent,
        worktree,
        ...(prompt !== undefined ? { prompt } : {}),
        presentation: flags.get('focus') === true ? 'focused' : 'background'
      })
      const warning = [reply.result.terminal.warning, reply.result.warning]
        .filter((entry): entry is string => Boolean(entry))
        .join('\n')
      const summary = {
        customAgentId: reply.result.customAgentId,
        name: reply.result.customAgentName,
        handle: reply.result.terminal.handle,
        tabId: reply.result.terminal.tabId ?? null,
        worktreeId: reply.result.terminal.worktreeId,
        surface: 'terminal' as const,
        ...(reply.result.promptDelivered !== undefined
          ? { promptDelivered: reply.result.promptDelivered }
          : {}),
        ...(warning ? { warning } : {})
      }
      printResult(
        { ...reply, result: summary },
        json,
        (value) =>
          `Started custom CLI agent ${value.name} (${value.customAgentId}) in terminal ${value.handle}.${value.warning ? `\nwarning: ${value.warning}` : ''}`
      )
      return
    }
    const launch = readCliAgentLaunch(flags, parseCliAgent(rawAgent), {
      createsWorktree: false
    })
    if (client.isRemote && !flags.has('worktree')) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Remote agent launch requires --worktree because the client cwd cannot identify a server worktree. Run `orca worktree ps --environment <host> --json` and pass --worktree id:<worktreeId>.'
      )
    }
    const selector = flags.get('worktree')
    const current = selector === undefined || selector === 'active' || selector === 'current'
    const worktree = current
      ? await resolveCurrentWorktreeSelector(cwd, client, { agent: launch.agent })
      : await getRequiredWorktreeSelector(flags, 'worktree', cwd, client)
    const capabilities = await getAgentLaunchCapabilities(client)
    if (!capabilities) {
      if (launch.operationId) {
        throw new RuntimeClientError(
          'agent_session_operation_unknown',
          'This host cannot replay the earlier launch. Return to the original execution host; do not retry without --retry-launch.'
        )
      }
      throw new RuntimeClientError(
        'incompatible_runtime',
        'This Orca host cannot start agents from the CLI. Update Orca on the execution host.'
      )
    }
    const result = await callAgentLaunch(
      client,
      launch,
      {
        target: { kind: 'existing', worktree },
        presentation: flags.get('focus') === true ? 'focused' : 'background'
      },
      capabilities,
      rawArgs
    )
    printResult(result, json, formatAgentLaunch)
  }
}
