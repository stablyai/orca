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
import { AGENT_LAUNCH_SERVICE_TIER_RUNTIME_CAPABILITY } from '#shared/agent-launch/contracts/agent-launch-runtime-capability'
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
  serviceTier?: string
}

export type OrchestrationWorkerLaunchReceipt = {
  requested: OrchestrationWorkerLaunchSelection
  effective: (OrchestrationWorkerLaunchSelection & { savedArguments?: string[] }) | null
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
  serviceTier?: string
}): OrchestrationWorkerLaunchReceipt {
  const selection = {
    agent: args.agent,
    model: args.model ?? null,
    effort: args.effort ?? null,
    ...(args.serviceTier ? { serviceTier: args.serviceTier } : {})
  }
  return { requested: selection, effective: { ...selection } }
}

/** A chat worker launches with the model and effort its session was seeded with, not only those the caller asked for. */
export function structuredWorkerLaunchReceipt(
  receipt: OrchestrationWorkerLaunchReceipt,
  options: Readonly<Record<string, string>> | undefined
): OrchestrationWorkerLaunchReceipt {
  return {
    ...receipt,
    effective: {
      agent: (receipt.effective ?? receipt.requested).agent,
      model: options?.model ?? null,
      effort: options?.effort ?? null,
      ...(options?.serviceTier ? { serviceTier: options.serviceTier } : {})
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
  return {
    ...receipt,
    effective: {
      agent: receipt.effective?.agent ?? (isTuiAgent(liveAgent) ? liveAgent : null),
      model: running?.options?.model ?? null,
      effort: running?.options?.effort ?? null,
      ...(running?.options?.serviceTier ? { serviceTier: running.options.serviceTier } : {})
    },
    effectiveSource: running ? 'session' : 'unavailable'
  }
}

export function createPendingWorkerLaunchReceipt(args: {
  agent: TuiAgent | null
  model?: string
  effort?: string
  serviceTier?: string
}): OrchestrationWorkerLaunchReceipt {
  return { requested: createWorkerLaunchReceipt(args).requested, effective: null }
}

export function formatDroppedInheritedLaunchWarning(
  dropped: AgentLaunchPreferences,
  reason: string
): string {
  const parts = [
    dropped.model ? `model ${dropped.model}` : undefined,
    dropped.serviceTier ? `service tier ${dropped.serviceTier}` : undefined,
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
  return {
    launch: { preferences: undefined, receipt: createWorkerLaunchReceipt({ agent }) },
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
    if (args.inheritedLaunchPreferences && (args.model || args.effort || args.serviceTier)) {
      const { agent, model, effort, serviceTier } = args
      return {
        preferences: { model, effort, serviceTier },
        receipt: createWorkerLaunchReceipt({ agent, model, effort, serviceTier }),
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
  { model, effort, serviceTier }: AgentLaunchPreferences
): string | undefined {
  const override = host.requireStore().getSettings().agentCmdOverrides?.[agent]
  if (!override) {
    return undefined
  }
  const command = tokenizeStartupCommand(override, resolveStartupShell(process.platform))
  if (!command.ok) {
    return AGENT_COMMAND_OVERRIDE_CONFLICT
  }
  const requested = {
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(serviceTier ? { serviceTier } : {})
  }
  const kept = yieldAgentChoicesToArgs(agent, requested, command.tokens)
  return Object.keys(kept).length < Object.keys(requested).length
    ? AGENT_COMMAND_OVERRIDE_CONFLICT
    : undefined
}

export function assertWorkerLaunchPreferencesCreateTerminal(args: {
  terminal?: string
  model?: string
  effort?: string
  serviceTier?: string
}): void {
  if (args.terminal && (args.model || args.effort || args.serviceTier)) {
    throw new OrchestrationError(
      'invalid_argument',
      args.serviceTier
        ? '--service-tier cannot be applied when reusing an existing terminal.'
        : '--model and --effort cannot be applied when reusing an existing terminal.'
    )
  }
}

export function resolveFederatedWorkerLaunchPreferences(args: {
  params: {
    agent?: string
    model?: string
    effort?: string
    serviceTier?: string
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
  serviceTier: string | undefined
  requestedLaunch: OrchestrationWorkerLaunchReceipt
  warning?: string
} {
  const { params, createsWorktree, capabilities, serverName } = args
  let { model, effort, serviceTier } = params
  let warning: string | undefined
  const tuiAgent = isTuiAgent(params.agent) ? params.agent : null
  if (
    (model || effort || serviceTier) &&
    tuiAgent &&
    (tuiAgent !== 'opencode' || createsWorktree)
  ) {
    const checked = checkAgentLaunchModelPreferences({
      agent: tuiAgent,
      createsWorktree,
      ...(args.surface ? { surface: args.surface } : {}),
      model,
      effort,
      listedEfforts: args.listedEfforts,
      serviceTier
    })
    if ('refusal' in checked) {
      if (!params.inheritedLaunchPreferences) {
        throw new OrchestrationError(checked.refusal.code, checked.refusal.message)
      }
      warning = formatDroppedInheritedLaunchWarning(
        { model, effort, serviceTier },
        checked.refusal.message
      )
      model = undefined
      effort = undefined
      serviceTier = undefined
    }
  }
  const missingTier =
    serviceTier && !capabilities?.includes(AGENT_LAUNCH_SERVICE_TIER_RUNTIME_CAPABILITY)
  if (
    missingTier ||
    ((model || effort) &&
      !capabilities?.includes(ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY))
  ) {
    const reason = missingTier
      ? `Connected server ${serverName} does not support --service-tier.`
      : `Connected server ${serverName} does not support worker model or effort overrides.`
    if (!params.inheritedLaunchPreferences) {
      throw new OrchestrationError('capability_unsupported', reason)
    }
    warning = formatDroppedInheritedLaunchWarning({ model, effort, serviceTier }, reason)
    model = undefined
    effort = undefined
    serviceTier = undefined
  }
  return {
    model,
    effort,
    serviceTier,
    requestedLaunch: createPendingWorkerLaunchReceipt({
      agent: tuiAgent,
      model,
      effort,
      serviceTier
    }),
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
