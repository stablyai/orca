import { AGENT_CONVERSATION_REFUSAL_CODES } from '#shared/agent-conversations/agent-conversation-contracts'
import type { CommandHandler } from '../dispatch/dispatch'
import {
  callAgentLaunch,
  formatAgentLaunch,
  getAgentLaunchCapabilities,
  parseCliAgent,
  readCliAgentLaunch,
  readCliCustomAcpLaunch,
  readCliCustomCliLaunch,
  readCliLaunchSurface,
  readRetryLaunchFlag,
  readSurfaceFlag
} from './agent-launch-request'
import {
  continuationAgent,
  formatContinuedAgentLaunch,
  prepareAgentLaunchContinuation,
  readContextFromFlag,
  RETRY_FIRST_ATTEMPT_HINT
} from './agent-launch-context-from'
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
  AGENT_LAUNCH_CUSTOM_ACP_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_CUSTOM_CLI_RUNTIME_CAPABILITY
} from '#shared/agent-launch/contracts/agent-launch-runtime-capability'
import { getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  getRequiredWorktreeSelector,
  resolveCurrentWorktreeSelector
} from '../workspace-selection/workspace-selector'

async function resolveCustomAgentTarget(
  client: RuntimeClient,
  rawAgent: string,
  surface: 'chat' | 'terminal' | undefined,
  hasCustomAcp: boolean
): Promise<'acp' | 'cli'> {
  if (surface === 'chat') {
    return 'acp'
  }
  if (surface === 'terminal' || !hasCustomAcp) {
    return 'cli'
  }
  const { settings } = (await client.call('settings.get')).result
  const acpAgents = normalizeCustomAcpAgents(settings.customAcpAgents)
  const cliAgents = normalizeCustomCliAgents(settings.customCliAgents)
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
    `Unknown agent "${rawAgent}" on this host (not a built-in, custom CLI, or custom ACP agent). Pass a built-in agent id or configure a custom agent in Settings → Agents.`
  )
}

export const AGENT_LAUNCH_HANDLERS: Record<string, CommandHandler> = {
  'agent launch': async ({ flags, client, cwd, json, rawArgs }) => {
    const contextFrom = readContextFromFlag(flags)
    // Only a hand-off may leave --agent out. Its --surface and --retry-launch are still checked before
    // any host call; --model and --effort once the source has named the agent.
    const rawAgent =
      contextFrom === undefined || flags.has('agent')
        ? getRequiredStringFlag(flags, 'agent')
        : undefined
    if (rawAgent !== undefined && contextFrom === undefined && !isTuiAgent(rawAgent)) {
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
      }
      const capabilities = await getAgentLaunchCapabilities(client)
      const hasCustomAcp = Boolean(
        capabilities?.includes(AGENT_LAUNCH_CUSTOM_ACP_RUNTIME_CAPABILITY)
      )
      const target = await resolveCustomAgentTarget(client, rawAgent, surface, hasCustomAcp)
      const selector = flags.get('worktree')
      const current = selector === undefined || selector === 'active' || selector === 'current'
      if (target === 'acp') {
        const { prompt, model, effort } = readCliCustomAcpLaunch(flags)
        if (!hasCustomAcp) {
          throw new RuntimeClientError(
            'incompatible_runtime',
            'This Orca host cannot launch custom ACP agents from the CLI. Update Orca on the execution host.'
          )
        }
        const worktree = current
          ? await resolveCurrentWorktreeSelector(cwd, client)
          : await getRequiredWorktreeSelector(flags, 'worktree', cwd, client)
        const reply = await client.call('customAcpAgent.launch', {
          agent: rawAgent,
          worktree,
          ...(prompt !== undefined ? { prompt } : {}),
          ...(model !== undefined ? { model } : {}),
          ...(effort !== undefined ? { effort } : {}),
          presentation: flags.get('focus') === true ? 'focused' : 'background'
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
      const worktree = current
        ? await resolveCurrentWorktreeSelector(cwd, client)
        : await getRequiredWorktreeSelector(flags, 'worktree', cwd, client)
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
    const explicit =
      rawAgent !== undefined
        ? readCliAgentLaunch(flags, parseCliAgent(rawAgent), { createsWorktree: false })
        : null
    if (explicit === null) {
      readSurfaceFlag(flags)
      readRetryLaunchFlag(flags)
    }
    // A hand-off names its target first, so the host can refuse a workspace on another host before anything starts.
    const continued =
      contextFrom === undefined
        ? null
        : await prepareAgentLaunchContinuation(
            client,
            contextFrom,
            flags.has('retry-launch'),
            flags.has('worktree')
              ? () => getRequiredWorktreeSelector(flags, 'worktree', cwd, client)
              : undefined
          )
    const launch =
      explicit ??
      readCliAgentLaunch(flags, continuationAgent(continued!.continuation), {
        createsWorktree: false
      })
    if (client.isRemote && !flags.has('worktree') && !continued) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Remote agent launch requires --worktree because the client cwd cannot identify a server worktree. Run `orca worktree ps --environment <host> --json` and pass --worktree id:<worktreeId>.'
      )
    }
    const selector = flags.get('worktree')
    if (continued && selector === undefined && !continued.continuation.worktreeId) {
      throw new RuntimeClientError(
        AGENT_CONVERSATION_REFUSAL_CODES.continuationNoWorkspace,
        `No record names the workspace agent ${continued.continuation.orcaSessionId} ran in. Pass --worktree <selector> for the new session.${flags.has('retry-launch') ? ` ${RETRY_FIRST_ATTEMPT_HINT}` : ''}`
      )
    }
    const current = selector === undefined || selector === 'active' || selector === 'current'
    const worktree = continued
      ? (continued.worktree ?? `id:${continued.continuation.worktreeId}`)
      : current
        ? await resolveCurrentWorktreeSelector(cwd, client, { agent: launch.agent })
        : await getRequiredWorktreeSelector(flags, 'worktree', cwd, client)
    const capabilities = continued?.capabilities ?? (await getAgentLaunchCapabilities(client))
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
      continued
        ? { ...launch, prompt: { text: continued.continuation.prompt, delivery: 'submit' } }
        : launch,
      {
        target: { kind: 'existing', worktree },
        presentation: flags.get('focus') === true ? 'focused' : 'background'
      },
      capabilities,
      rawArgs
    )
    if (!continued) {
      printResult(result, json, formatAgentLaunch)
      return
    }
    const { orcaSessionId, agent, transcriptPath } = continued.continuation
    printResult(
      {
        ...result,
        result: { ...result.result, continuedFrom: { orcaSessionId, agent, transcriptPath } }
      },
      json,
      formatContinuedAgentLaunch
    )
  }
}
