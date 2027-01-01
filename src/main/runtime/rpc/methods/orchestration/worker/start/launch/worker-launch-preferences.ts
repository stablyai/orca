import { applyAgentCopyById } from '#shared/agent-launch/catalog/agent-copies'
import { agentCopyForAgent } from '#shared/agent-launch/catalog/agent-copy-id'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { AgentLaunchPreferences } from '../../../../../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import {
  checkAgentLaunchModelPreferences,
  isStructuredOnlyWorkerLaunchPreferences,
  structuredOnlyModelLaunchRefusal
} from '../../../../../../../../shared/agent-launch/choices/agent-launch-model-preferences'
import { yieldAgentChoicesToArgs } from '#shared/agent-launch/choices/agent-choice-layers'
import { AGENT_COMMAND_OVERRIDE_CONFLICT } from '#shared/agent-launch/startup/tui-agent-launch-command'
import {
  resolveStartupShell,
  tokenizeStartupCommand
} from '#shared/agent-launch/startup/tui-agent-startup-shell'
import { ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY } from '../../../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import type { AgentLaunchSurface } from '#shared/agent-launch/contracts/agent-launch-surface'
import type { TuiAgent } from '../../../../../../../../shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '../../../../../../../../shared/agent-launch/catalog/tui-agent-config'
import type { RuntimeHostPart } from '../../../../../../construction/runtime-host-part'
import type { AgentMailPart } from '../../../../../../orchestration/mailbox/agent-mail-part'
import type { AgentMessageSender } from '../../../../../../../../shared/agent-session/journal/agent-session-message-source'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import { structuredWorkerSession } from '../../../../../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'

export type OrchestrationWorkerLaunchSelection = {
  agent: TuiAgent | null
  model: string | null
  effort: string | null
}

export type OrchestrationWorkerLaunchReceipt = {
  requested: OrchestrationWorkerLaunchSelection
  effective:
    | (OrchestrationWorkerLaunchSelection & {
        savedArguments?: string[]
        sessionAgentCopy?: string
      })
    | null
  /** Where a reused worker's model and effort were read; absent for a launch and on older hosts. */
  effectiveSource?: 'session' | 'unavailable'
}

export type ResolvedWorkerLaunch = {
  preferences: AgentLaunchPreferences | undefined
  receipt: OrchestrationWorkerLaunchReceipt
  /** Why a terminal cannot take these inherited preferences; a chat seeds them as its options. */
  terminalRefusal?: string
}

export function createWorkerLaunchReceipt(args: {
  agent: TuiAgent | null
  model?: string
  effort?: string
}): OrchestrationWorkerLaunchReceipt {
  const selection = {
    agent: args.agent,
    model: args.model ?? null,
    effort: args.effort ?? null
  }
  return { requested: selection, effective: { ...selection } }
}

/** A chat worker launches with the model and effort its session was seeded with, not only those the caller asked for. */
export function structuredWorkerLaunchReceipt(
  receipt: OrchestrationWorkerLaunchReceipt,
  session: Pick<AgentSessionRecord, 'options' | 'agentCopy'> | undefined
): OrchestrationWorkerLaunchReceipt {
  const { agent } = receipt.effective ?? receipt.requested
  const sessionAgentCopy = agentCopyForAgent(session?.agentCopy, agent ?? '')
  return {
    ...receipt,
    effective: {
      agent,
      model: session?.options?.model ?? null,
      effort: session?.options?.effort ?? null,
      ...(sessionAgentCopy ? { sessionAgentCopy } : {})
    }
  }
}

/** A reuse start launches nothing: what already runs there is its effective launch, so mail from a
 *  start that never binds still names it. A terminal's model can change unseen, so it is unavailable. */
export function reusedWorkerLaunchReceipt(
  mail: Pick<AgentMailPart, 'orchestrationSenderNames'>,
  receipt: OrchestrationWorkerLaunchReceipt,
  party: AgentMessageSender['party']
): OrchestrationWorkerLaunchReceipt {
  const liveAgent = mail.orchestrationSenderNames.liveAgentOf(party)
  const session = party.orcaSessionId
    ? structuredWorkerSession({ sessionId: party.orcaSessionId })
    : undefined
  const running = session?.kind === 'here' ? session.record : undefined
  const agent = receipt.effective?.agent ?? (isTuiAgent(liveAgent) ? liveAgent : null)
  return {
    ...structuredWorkerLaunchReceipt(
      { ...receipt, effective: { agent, model: null, effort: null } },
      running
    ),
    effectiveSource: running ? 'session' : 'unavailable'
  }
}

export function createPendingWorkerLaunchReceipt(args: {
  agent: TuiAgent | null
  model?: string
  effort?: string
}): OrchestrationWorkerLaunchReceipt {
  return {
    requested: {
      agent: args.agent,
      model: args.model ?? null,
      effort: args.effort ?? null
    },
    effective: null
  }
}

export function formatDroppedInheritedLaunchWarning(
  dropped: { model?: string; effort?: string },
  reason: string
): string {
  const parts = [
    dropped.model ? `model ${dropped.model}` : undefined,
    dropped.effort ? `effort ${dropped.effort}` : undefined
  ].filter((part): part is string => Boolean(part))
  const detail = reason.replace(/\s+/g, ' ').trim()
  return `not carrying over ${parts.join(' / ')}: ${detail}`
}

export function joinWorkerStartWarnings(
  ...warnings: readonly (string | undefined)[]
): string | undefined {
  const present = warnings.filter((warning): warning is string => Boolean(warning))
  return present.length ? present.join(' ') : undefined
}

export function settleWorkerLaunchPreferencesForMode(
  agent: TuiAgent | undefined,
  mode: 'structured' | 'terminal',
  inheritedLaunchPreferences: boolean | undefined,
  launch: ResolvedWorkerLaunch,
  warning: string | undefined
): { launch: ResolvedWorkerLaunch; warning: string | undefined } {
  if (
    !agent ||
    mode === 'structured' ||
    (!launch.preferences?.model && !launch.preferences?.effort)
  ) {
    return { launch, warning }
  }
  const message =
    launch.terminalRefusal ??
    (isStructuredOnlyWorkerLaunchPreferences(agent)
      ? structuredOnlyModelLaunchRefusal(agent)
      : undefined)
  if (!message) {
    return { launch, warning }
  }
  if (!inheritedLaunchPreferences) {
    throw new OrchestrationError('capability_unsupported', message)
  }
  // Only the model and effort are dropped: a copy still starts as itself.
  const agentCopy = launch.preferences?.agentCopy
  return {
    launch: {
      preferences: agentCopy ? { agentCopy } : undefined,
      receipt: createWorkerLaunchReceipt({ agent })
    },
    warning: joinWorkerStartWarnings(
      warning,
      formatDroppedInheritedLaunchWarning(launch.preferences, message)
    )
  }
}

export function resolveWorkerLaunchPreferences(
  args: Parameters<typeof checkAgentLaunchModelPreferences>[0] & {
    inheritedLaunchPreferences?: boolean
  }
): ResolvedWorkerLaunch {
  const checked = checkAgentLaunchModelPreferences(args)
  if ('refusal' in checked) {
    if (args.inheritedLaunchPreferences && (args.model || args.effort)) {
      const { agent, model, effort } = args
      return {
        preferences: { model, effort },
        receipt: createWorkerLaunchReceipt({ agent, model, effort }),
        terminalRefusal: checked.refusal.message
      }
    }
    throw new OrchestrationError(checked.refusal.code, checked.refusal.message)
  }
  const { preferences } = checked
  return {
    preferences,
    receipt: createWorkerLaunchReceipt({ agent: args.agent, ...preferences }),
    ...(args.inheritedLaunchPreferences &&
    preferences &&
    isStructuredOnlyWorkerLaunchPreferences(args.agent)
      ? { terminalRefusal: structuredOnlyModelLaunchRefusal(args.agent) }
      : {})
  }
}

/** Why a terminal cannot add these preferences to the user's own command for the agent, which already sets one. */
export function agentCommandOverrideRefusal(
  host: Pick<RuntimeHostPart, 'requireStore'>,
  agent: TuiAgent,
  { model, effort, agentCopy }: Pick<AgentLaunchPreferences, 'model' | 'effort' | 'agentCopy'>
): string | undefined {
  const override = applyAgentCopyById(host.requireStore().getSettings(), agentCopy)
    .agentCmdOverrides?.[agent]
  if (!override) {
    return undefined
  }
  const command = tokenizeStartupCommand(override, resolveStartupShell(process.platform))
  if (!command.ok) {
    return AGENT_COMMAND_OVERRIDE_CONFLICT
  }
  const requested = { ...(model ? { model } : {}), ...(effort ? { effort } : {}) }
  const kept = yieldAgentChoicesToArgs(agent, requested, command.tokens)
  return Object.keys(kept).length < Object.keys(requested).length
    ? AGENT_COMMAND_OVERRIDE_CONFLICT
    : undefined
}

export function assertWorkerLaunchPreferencesCreateTerminal(args: {
  terminal?: string
  model?: string
  effort?: string
}): void {
  if (args.terminal && (args.model || args.effort)) {
    throw new OrchestrationError(
      'invalid_argument',
      '--model and --effort cannot be applied when reusing an existing terminal.'
    )
  }
}

export function assertWorkerLaunchPreferencesRuntimeSupported(args: {
  model?: string
  effort?: string
  capabilities?: readonly string[]
  serverName: string
}): void {
  if (
    (args.model || args.effort) &&
    !args.capabilities?.includes(ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY)
  ) {
    throw new OrchestrationError(
      'capability_unsupported',
      `Connected server ${args.serverName} does not support worker model or effort overrides.`
    )
  }
}

export function resolveFederatedWorkerLaunchPreferences(args: {
  params: {
    agent?: string
    model?: string
    effort?: string
    inheritedLaunchPreferences?: boolean
  }
  createsWorktree: boolean
  surface?: AgentLaunchSurface
  capabilities?: readonly string[]
  serverName: string
  listedEfforts?: readonly string[]
}): {
  model: string | undefined
  effort: string | undefined
  requestedLaunch: OrchestrationWorkerLaunchReceipt
  warning?: string
} {
  const { params, createsWorktree, capabilities, serverName } = args
  let { model, effort } = params
  let warning: string | undefined
  const tuiAgent = isTuiAgent(params.agent) ? params.agent : null
  if ((model || effort) && tuiAgent && (tuiAgent !== 'opencode' || createsWorktree)) {
    const checked = checkAgentLaunchModelPreferences({
      agent: tuiAgent,
      createsWorktree,
      ...(args.surface ? { surface: args.surface } : {}),
      model,
      effort,
      listedEfforts: args.listedEfforts
    })
    if ('refusal' in checked) {
      if (!params.inheritedLaunchPreferences) {
        throw new OrchestrationError(checked.refusal.code, checked.refusal.message)
      }
      warning = formatDroppedInheritedLaunchWarning({ model, effort }, checked.refusal.message)
      model = undefined
      effort = undefined
    }
  }
  if (
    (model || effort) &&
    !capabilities?.includes(ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY)
  ) {
    if (!params.inheritedLaunchPreferences) {
      assertWorkerLaunchPreferencesRuntimeSupported({ model, effort, capabilities, serverName })
    }
    warning = formatDroppedInheritedLaunchWarning(
      { model, effort },
      `Connected server ${serverName} does not support worker model or effort overrides.`
    )
    model = undefined
    effort = undefined
  }
  return {
    model,
    effort,
    requestedLaunch: createPendingWorkerLaunchReceipt({ agent: tuiAgent, model, effort }),
    ...(warning ? { warning } : {})
  }
}

export function resolveFederatedWorkerLaunchReceipt(
  remote: OrchestrationWorkerLaunchReceipt | undefined,
  requested: OrchestrationWorkerLaunchReceipt,
  remoteReady: boolean
): OrchestrationWorkerLaunchReceipt {
  if (remote) {
    return remote
  }
  return remoteReady
    ? { requested: requested.requested, effective: { ...requested.requested } }
    : requested
}
