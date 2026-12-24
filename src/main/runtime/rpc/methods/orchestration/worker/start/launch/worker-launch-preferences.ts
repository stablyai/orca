import { z } from 'zod'
import type { AgentLaunchPreferences } from '../../../../../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import {
  checkAgentLaunchModelPreferences,
  isStructuredOnlyWorkerLaunchPreferences,
  structuredOnlyModelLaunchRefusal
} from '../../../../../../../../shared/agent-launch/choices/agent-launch-model-preferences'
import { AGENT_LAUNCH_ULTRACODE_RUNTIME_CAPABILITY } from '../../../../../../../../shared/agent-launch/contracts/agent-launch-runtime-capability'
import { ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY } from '../../../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import type { AgentLaunchSurface } from '../../../../../../../../shared/agent-launch/contracts/agent-launch-surface'
import type { TuiAgent } from '../../../../../../../../shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '../../../../../../../../shared/agent-launch/catalog/tui-agent-config'
import { lazyZodSchema } from '../../../../../../../../shared/schema/lazy-zod-schema'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import type { AgentMessageSender } from '../../../../../../../../shared/agent-session/journal/agent-session-message-source'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'

export type OrchestrationWorkerLaunchSelection = {
  agent: TuiAgent | null
  model: string | null
  effort: string | null
  /** Absent when this launch left Ultracode to Claude's own settings. */
  ultracode?: true
}

/** A worker start's `--model`, `--effort` and `--ultracode`. */
export type WorkerLaunchChoices = { model?: string; effort?: string; ultracode?: true }

export function hasWorkerLaunchChoice({ model, effort, ultracode }: WorkerLaunchChoices): boolean {
  return Boolean(model || effort || ultracode)
}

type AgentWorkerLaunchChoices = WorkerLaunchChoices & { agent: TuiAgent | null }

export type OrchestrationWorkerLaunchReceipt = {
  requested: OrchestrationWorkerLaunchSelection
  effective: (OrchestrationWorkerLaunchSelection & { savedArguments?: string[] }) | null
}

export function createWorkerLaunchReceipt(
  args: AgentWorkerLaunchChoices
): OrchestrationWorkerLaunchReceipt {
  const selection = {
    agent: args.agent,
    model: args.model ?? null,
    effort: args.effort ?? null,
    ...(args.ultracode ? { ultracode: args.ultracode } : {})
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
      ...(receipt.effective ?? receipt.requested),
      model: options?.model ?? null,
      effort: options?.effort ?? null,
      ...(options?.ultracode === 'true' ? { ultracode: true } : {})
    }
  }
}

/** A reuse start launches nothing; the agent already running there is its effective agent, so
 *  mail from a start that never binds still names it. */
export function reusedWorkerLaunchReceipt(
  runtime: Pick<OrcaRuntimeService, 'orchestrationSenderNames'>,
  receipt: OrchestrationWorkerLaunchReceipt,
  party: AgentMessageSender['party']
): OrchestrationWorkerLaunchReceipt {
  if (receipt.effective?.agent) {
    return receipt
  }
  const running = runtime.orchestrationSenderNames.liveAgentOf(party)
  return isTuiAgent(running)
    ? {
        ...receipt,
        effective: { ...(receipt.effective ?? receipt.requested), agent: running }
      }
    : receipt
}

export function createPendingWorkerLaunchReceipt(
  args: AgentWorkerLaunchChoices
): OrchestrationWorkerLaunchReceipt {
  return {
    requested: {
      agent: args.agent,
      model: args.model ?? null,
      effort: args.effort ?? null,
      ...(args.ultracode ? { ultracode: args.ultracode } : {})
    },
    effective: null
  }
}

export function formatDroppedInheritedLaunchWarning(
  dropped: { model?: string; effort?: string; ultracode?: 'true' | true },
  reason: string
): string {
  const parts = [
    dropped.model ? `model ${dropped.model}` : undefined,
    dropped.effort ? `effort ${dropped.effort}` : undefined,
    dropped.ultracode ? 'Ultracode' : undefined
  ].filter((part): part is string => Boolean(part))
  const detail = reason.replace(/\s+/g, ' ').trim()
  return `not carrying over ${parts.join(' / ')} from the earlier worker: ${detail}`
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
  launch: {
    preferences: AgentLaunchPreferences | undefined
    receipt: OrchestrationWorkerLaunchReceipt
  },
  warning: string | undefined
) {
  if (
    !agent ||
    mode === 'structured' ||
    !isStructuredOnlyWorkerLaunchPreferences(agent) ||
    (!launch.preferences?.model && !launch.preferences?.effort)
  ) {
    return { launch, warning }
  }
  const message = structuredOnlyModelLaunchRefusal(agent)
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

export function resolveWorkerLaunchPreferences(args: {
  agent: TuiAgent
  openCodeModelLaunchSupported?: boolean
  createsWorktree?: boolean
  surface?: AgentLaunchSurface
  model?: string
  effort?: string
  ultracode?: true
  inheritedLaunchPreferences?: boolean
}): {
  preferences: AgentLaunchPreferences | undefined
  receipt: OrchestrationWorkerLaunchReceipt
  warning?: string
} {
  const checked = checkAgentLaunchModelPreferences(args)
  if ('refusal' in checked) {
    if (args.inheritedLaunchPreferences && hasWorkerLaunchChoice(args)) {
      return {
        preferences: undefined,
        receipt: createWorkerLaunchReceipt({ agent: args.agent }),
        warning: formatDroppedInheritedLaunchWarning(args, checked.refusal.message)
      }
    }
    throw new OrchestrationError(checked.refusal.code, checked.refusal.message)
  }
  const { preferences } = checked
  return {
    preferences,
    receipt: createWorkerLaunchReceipt(args)
  }
}

export function assertWorkerLaunchPreferencesCreateTerminal(
  args: WorkerLaunchChoices & { terminal?: string }
): void {
  if (args.terminal && hasWorkerLaunchChoice(args)) {
    throw new OrchestrationError(
      'invalid_argument',
      '--model, --effort and --ultracode cannot be applied when reusing an existing terminal.'
    )
  }
}

/** A server that applies Ultracode also applies a model and effort. */
export function workerLaunchPreferencesCapability(ultracode: true | undefined): string {
  return ultracode
    ? AGENT_LAUNCH_ULTRACODE_RUNTIME_CAPABILITY
    : ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY
}

export function resolveFederatedWorkerLaunchPreferences(args: {
  params: WorkerLaunchChoices & { agent?: string; inheritedLaunchPreferences?: boolean }
  createsWorktree: boolean
  capabilities?: readonly string[]
  serverName: string
}): {
  model: string | undefined
  effort: string | undefined
  ultracode: true | undefined
  requestedLaunch: OrchestrationWorkerLaunchReceipt
  warning?: string
} {
  const { params, createsWorktree, capabilities, serverName } = args
  let { model, effort, ultracode } = params
  let warning: string | undefined
  const tuiAgent = isTuiAgent(params.agent) ? params.agent : null
  if ((model || effort || ultracode) && tuiAgent && (tuiAgent !== 'opencode' || createsWorktree)) {
    const checked = checkAgentLaunchModelPreferences({
      agent: tuiAgent,
      createsWorktree,
      model,
      effort,
      ultracode
    })
    if ('refusal' in checked) {
      if (!params.inheritedLaunchPreferences) {
        throw new OrchestrationError(checked.refusal.code, checked.refusal.message)
      }
      warning = formatDroppedInheritedLaunchWarning(
        { model, effort, ultracode },
        checked.refusal.message
      )
      model = undefined
      effort = undefined
      ultracode = undefined
    }
  }
  if (
    (model || effort || ultracode) &&
    !capabilities?.includes(workerLaunchPreferencesCapability(ultracode))
  ) {
    const message = `Connected server ${serverName} does not support worker ${ultracode ? 'Ultracode' : 'model or effort'} overrides.`
    if (!params.inheritedLaunchPreferences) {
      throw new OrchestrationError('capability_unsupported', message)
    }
    warning = formatDroppedInheritedLaunchWarning({ model, effort, ultracode }, message)
    model = undefined
    effort = undefined
    ultracode = undefined
  }
  const choices = { model, effort, ultracode }
  return {
    ...choices,
    requestedLaunch: createPendingWorkerLaunchReceipt({ agent: tuiAgent, ...choices }),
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

const RecordedStartOptions = lazyZodSchema(() =>
  z.looseObject({
    agent: z.string().nullish(),
    resolvedWorktreeId: z.string().nullish(),
    launch: z
      .looseObject({
        requested: z
          .looseObject({
            agent: z.string().nullish(),
            model: z.string().nullish(),
            effort: z.string().nullish(),
            ultracode: z.literal(true).optional().catch(undefined)
          })
          .nullish()
      })
      .nullish()
  })
)

export type RecordedWorkerLaunchOptions = WorkerLaunchChoices & {
  agent?: string
  requestedAgent?: string
  resolvedWorktreeId?: string
}

const nonEmptyOption = (value: string | null | undefined): string | undefined =>
  value?.trim() || undefined

export function parseRecordedWorkerLaunchOptions(raw: string): RecordedWorkerLaunchOptions {
  let decoded: unknown
  try {
    decoded = JSON.parse(raw)
  } catch {
    return {}
  }
  const parsed = RecordedStartOptions.safeParse(decoded)
  if (!parsed.success) {
    return {}
  }
  const requested = parsed.data.launch?.requested
  const requestedAgent = nonEmptyOption(requested?.agent)
  return {
    agent: nonEmptyOption(parsed.data.agent) ?? requestedAgent,
    requestedAgent,
    model: nonEmptyOption(requested?.model),
    effort: nonEmptyOption(requested?.effort),
    ultracode: requested?.ultracode,
    resolvedWorktreeId: nonEmptyOption(parsed.data.resolvedWorktreeId)
  }
}
