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
  customAcpFocusWarning,
  customCliFocusWarning,
  mergeLaunchWarnings,
  withoutLaunchWarning
} from '#shared/agent-launch/custom-agent-focus-warning'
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
import { structuredAgentSessionHostTabId } from '#shared/agent-session/view/structured-agent-session-host-tab-id'
import {
  AGENT_LAUNCH_CUSTOM_ACP_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_CUSTOM_CLI_RUNTIME_CAPABILITY
} from '#shared/agent-launch/contracts/agent-launch-runtime-capability'
import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { getRequiredStringFlag } from '../arguments/flags'
import { followUpServerFlag } from '../hosts/remote-server-selection'
import { printResult } from '../output/command-result-output'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError, RuntimeRpcFailureError } from '../runtime/connection/types'
import { revealPairedAgentTabOnLocalDesktop } from '../terminals/paired-terminal-desktop-reveal'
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

async function focusRemoteCustomAcpLaunch(
  client: RuntimeClient,
  reply: { worktreeId: string; sessionId: string; warning?: string }
): Promise<string | undefined> {
  const focusWarning = customAcpFocusWarning(reply.sessionId)
  const focusedLocally = await revealPairedAgentTabOnLocalDesktop(client, {
    worktreeId: reply.worktreeId,
    tabId: structuredAgentSessionHostTabId(reply.sessionId)
  })
  return focusedLocally
    ? withoutLaunchWarning(reply.warning, focusWarning)
    : mergeLaunchWarnings(reply.warning, focusWarning)
}

async function focusRemoteCustomCliLaunch(
  client: RuntimeClient,
  flags: ReadonlyMap<string, string | boolean>,
  reply: {
    terminal: {
      handle: string
      tabId?: string | null
      paneKey?: string | null
      worktreeId: string
      warning?: string
    }
    warning?: string
  }
): Promise<string | undefined> {
  const pane = reply.terminal.paneKey ? parsePaneKey(reply.terminal.paneKey) : null
  const tabId = pane?.tabId ?? reply.terminal.tabId ?? undefined
  const focusedLocally = tabId
    ? await revealPairedAgentTabOnLocalDesktop(client, {
        worktreeId: reply.terminal.worktreeId,
        tabId,
        leafId: pane?.leafId ?? null
      })
    : false
  const bareFocusWarning = customCliFocusWarning(reply.terminal.handle)
  const cleanedTerminalWarning = withoutLaunchWarning(reply.terminal.warning, bareFocusWarning)
  const cleanedHostWarning = withoutLaunchWarning(reply.warning, bareFocusWarning)
  return focusedLocally
    ? mergeLaunchWarnings(cleanedTerminalWarning, cleanedHostWarning)
    : mergeLaunchWarnings(
        cleanedTerminalWarning,
        cleanedHostWarning,
        customCliFocusWarning(reply.terminal.handle, followUpServerFlag(flags))
      )
}

async function launchCustomAcpCli(args: {
  flags: Map<string, string | boolean>
  client: RuntimeClient
  json: boolean
  rawAgent: string
  resolvedWorktree: string | undefined
  resolveWorktree: () => Promise<string>
  hasCustomAcp: boolean
}): Promise<void> {
  const { flags, client, json, rawAgent, resolvedWorktree, resolveWorktree, hasCustomAcp } = args
  const { prompt, model, effort } = readCliCustomAcpLaunch(flags)
  if (!hasCustomAcp) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Orca host cannot launch custom ACP agents from the CLI. Update Orca on the execution host.'
    )
  }
  const worktree = resolvedWorktree ?? (await resolveWorktree())
  const focus = flags.get('focus') === true
  const reply = await client
    .call('customAcpAgent.launch', {
      agent: rawAgent,
      worktree,
      ...(prompt !== undefined ? { prompt } : {}),
      ...(model !== undefined ? { model } : {}),
      ...(effort !== undefined ? { effort } : {}),
      // Remote focus goes through bounded local desktop reveal so a late server follow cannot override a timeout.
      presentation: !client.isRemote && focus ? 'focused' : 'background'
    })
    .catch((error: unknown) => {
      throw explainChatLaunchRefusal(error)
    })
  const warning =
    client.isRemote && focus
      ? await focusRemoteCustomAcpLaunch(client, reply.result)
      : reply.result.warning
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
      : {}),
    ...(warning ? { warning } : {})
  }
  printResult(
    { ...reply, result: summary },
    json,
    (value) =>
      `Started custom ACP agent ${value.name} (${value.customAgentId}) in chat ${value.sessionId}.${value.warning ? `\nwarning: ${value.warning}` : ''}`
  )
}

async function launchCustomCli(args: {
  flags: Map<string, string | boolean>
  client: RuntimeClient
  json: boolean
  rawAgent: string
  resolvedWorktree: string | undefined
  resolveWorktree: () => Promise<string>
  capabilities: readonly string[] | null
}): Promise<void> {
  const { flags, client, json, rawAgent, resolvedWorktree, resolveWorktree, capabilities } = args
  const { prompt } = readCliCustomCliLaunch(flags)
  if (!capabilities?.includes(AGENT_LAUNCH_CUSTOM_CLI_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Orca host cannot launch custom CLI agents from the CLI. Update Orca on the execution host.'
    )
  }
  const worktree = resolvedWorktree ?? (await resolveWorktree())
  const focus = flags.get('focus') === true
  const reply = await client.call('customCliAgent.launch', {
    agent: rawAgent,
    worktree,
    ...(prompt !== undefined ? { prompt } : {}),
    // Remote focus goes through bounded local desktop reveal so a late server follow cannot override a timeout.
    presentation: !client.isRemote && focus ? 'focused' : 'background'
  })
  const warning =
    client.isRemote && focus
      ? await focusRemoteCustomCliLaunch(client, flags, reply.result)
      : mergeLaunchWarnings(reply.result.terminal.warning, reply.result.warning)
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
        await launchCustomAcpCli({
          flags,
          client,
          json,
          rawAgent,
          resolvedWorktree,
          resolveWorktree,
          hasCustomAcp
        })
        return
      }
      await launchCustomCli({
        flags,
        client,
        json,
        rawAgent,
        resolvedWorktree,
        resolveWorktree,
        capabilities
      })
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
