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
  agent: string | null
  model: string | null
  effort: string | null
}

export type OrchestrationWorkerLaunchReceipt = {
  /** `ownerEffort`: the caller said the bot's owner named this effort (`--owner-effort`), here or, with
   *  no effort requested, at the start whose chat this one continues. */
  requested: OrchestrationWorkerLaunchSelection & { ownerEffort?: true }
  effective: (OrchestrationWorkerLaunchSelection & { savedArguments?: string[] }) | null
  /** Where a reused worker's model and effort were read; absent for a launch and on older hosts. */
  effectiveSource?: 'session' | 'unavailable'
}

export type ResolvedWorkerLaunch = {
  /** A host-registered chat only. Never a terminal command. */
  customAcpAgent?: string
  preferences: AgentLaunchPreferences | undefined
  receipt: OrchestrationWorkerLaunchReceipt
  /** Why a terminal cannot take these inherited preferences; a chat seeds them as its options. */
  terminalRefusal?: string
}

export function createWorkerLaunchReceipt(args: {
  agent: string | null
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

/** Kept with the start, so a retry of it is outside the bot's effort range too. */
export function withOwnerEffort(
  receipt: OrchestrationWorkerLaunchReceipt,
  ownerEffort: true | undefined
): OrchestrationWorkerLaunchReceipt {
  return ownerEffort && receipt.requested.effort
    ? { ...receipt, requested: { ...receipt.requested, ownerEffort } }
    : receipt
}

/** A chat worker launches with the model and effort its session was seeded with, not only those the caller asked for. */
export function structuredWorkerLaunchReceipt(
  receipt: OrchestrationWorkerLaunchReceipt,
  options: Readonly<Record<string, string>> | undefined
): OrchestrationWorkerLaunchReceipt {
  return {
    ...receipt,
    effective: {
      ...(receipt.effective ?? receipt.requested),
      model: options?.model ?? null,
      effort: options?.effort ?? null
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
      agent:
        receipt.effective?.agent ?? running?.provider ?? (isTuiAgent(liveAgent) ? liveAgent : null),
      model: running?.options?.model ?? null,
      effort: running?.options?.effort ?? null
    },
    effectiveSource: running ? 'session' : 'unavailable'
  }
}

export function createPendingWorkerLaunchReceipt(args: {
  agent: string | null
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
  { model, effort }: { model?: string; effort?: string }
): string | undefined {
  const override = host.requireStore().getSettings().agentCmdOverrides?.[agent]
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
    ownerEffort?: true
    inheritedLaunchPreferences?: boolean
  }
  /** What the caller asked for, when `params.effort` was moved into a range here. */
  askedEffort?: string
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
    requestedLaunch: withOwnerEffort(
      createPendingWorkerLaunchReceipt({
        agent: tuiAgent,
        model,
        // One left out before this call was still asked for; one dropped here is not kept.
        effort: params.effort ? effort && (args.askedEffort ?? effort) : args.askedEffort
      }),
      params.ownerEffort
    ),
    ...(warning ? { warning } : {})
  }
}

/** What ran comes from the server; what was asked for is known only here, where a range moved it. */
export function resolveFederatedWorkerLaunchReceipt(
  remote: { state: string; launch?: OrchestrationWorkerLaunchReceipt },
  local: OrchestrationWorkerLaunchReceipt,
  sentEffort: string | undefined
): OrchestrationWorkerLaunchReceipt {
  const { requested } = local
  const { agent, model, effort } = requested
  if (remote.launch) {
    return {
      ...remote.launch,
      requested: { ...requested, agent: agent ?? remote.launch.requested?.agent ?? null }
    }
  }
  return remote.state === 'ready'
    ? { requested, effective: { agent, model, effort: (effort && sentEffort) ?? null } }
    : local
}
