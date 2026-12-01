import type { AgentStartupPlanInputs } from '../../../shared/agent-launch/startup/agent-startup-plan-inputs'
import {
  buildAgentDraftLaunchPlan,
  buildAgentStartupPlan,
  type AgentStartupPlan
} from '../../../shared/agent-launch/startup/tui-agent-startup'
import { planStartupWithPromptCandidate } from '../../../shared/agent-launch/startup/startup-line-prompt-carry'
import { buildSleepingAgentLaunchConfig } from '../../../shared/agent-session/lifecycle/resume/sleeping-agent-launch-config'
import type { SleepingAgentLaunchConfig } from '../../../shared/agent-session/lifecycle/agent-session-resume'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import { probeOpenCodeLaunchModelContext } from './opencode-launch-model-context'
import { resolveOpenCodeLaunchModelConfig } from './opencode-launch-model-config'
import {
  isVerifiedOpenCodeConfigModelVersion,
  isVerifiedOpenCodeLegacyModelVersion
} from './opencode-model-version-policy'
import {
  getTuiAgentLaunchCommand,
  TUI_AGENT_CONFIG
} from '../../../shared/agent-launch/catalog/tui-agent-config'
import { applyManagedDataAccountEnvironment } from '../../managed-data-accounts/launch-environment'
import { OrchestrationError } from '../../runtime/orchestration/orchestration-error'
import { probeOpenCodeLaunchCapabilities } from './opencode-launch-capabilities'
import { probeOpenCodeConfiguredModel } from './opencode-configured-model'
import { resolveOpenCodeDirectModelExecutable } from './opencode-model-executable'
import {
  OPENCODE_MODEL_CONFIG_REFUSAL,
  OPENCODE_MODEL_TRANSPORT_REFUSAL,
  OPENCODE_MODEL_VERSION_REFUSAL
} from '../../../shared/agent-launch/choices/agent-launch-model-preferences'

type StartupScope = {
  inputs: AgentStartupPlanInputs
  cwd: string
  isWsl?: boolean
  hostIdentity?: string
  signal?: AbortSignal
  /** Only orchestration launches wait for the model row; user launches keep their own path. */
  launchSource?: string
}

function refuseModel(message = OPENCODE_MODEL_TRANSPORT_REFUSAL): never {
  throw new OrchestrationError('capability_unsupported', message)
}

function resolveOpenCodeLaunchCommandAndEnv(
  options: Pick<StartupScope, 'inputs' | 'cwd' | 'hostIdentity'>
): { command: string; env: Record<string, string> } {
  const { inputs } = options
  const command =
    inputs.cmdOverrides.opencode ||
    getTuiAgentLaunchCommand(TUI_AGENT_CONFIG.opencode, inputs.platform)
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries({ ...process.env, ...inputs.agentEnv })) {
    if (value !== undefined) {
      env[key] = value
    }
  }
  applyManagedDataAccountEnvironment(env, { launchAgent: 'opencode' })
  return { command, env }
}

/** The provider token a TUI status row paints for a `provider/model#variant` reference. */
function modelProviderToken(model: string): string | undefined {
  const slash = model.indexOf('/')
  return slash > 0 ? model.slice(0, slash).trim() || undefined : undefined
}

/** A config-model provider is only knowable from OpenCode's own resolved config. */
async function resolveConfiguredProviderName(options: StartupScope): Promise<string | null> {
  if (
    options.launchSource !== 'orchestration' ||
    options.inputs.isRemote ||
    options.isWsl ||
    options.inputs.platform !== process.platform ||
    options.signal?.aborted
  ) {
    return null
  }
  const { command, env } = resolveOpenCodeLaunchCommandAndEnv(options)
  const executable = await resolveOpenCodeDirectModelExecutable({
    command,
    cwd: options.cwd,
    env
  }).catch(() => null)
  if (!executable) {
    return null
  }
  const configured = await probeOpenCodeConfiguredModel({
    executable,
    cwd: options.cwd,
    env,
    ...(options.signal ? { signal: options.signal } : {})
  }).catch(() => null)
  return configured?.providerName ?? configured?.providerID ?? null
}

export async function resolveOpenCodeModelLaunchRoute(
  options: Pick<StartupScope, 'inputs' | 'cwd' | 'hostIdentity'>
) {
  const { command, env } = resolveOpenCodeLaunchCommandAndEnv(options)
  const capabilities = await probeOpenCodeLaunchCapabilities({
    command,
    agent: 'opencode',
    cwd: options.cwd,
    env,
    hostIdentity: options.hostIdentity
  }).catch(() => null)
  const legacy = isVerifiedOpenCodeLegacyModelVersion(capabilities?.version)
  if (!legacy && !isVerifiedOpenCodeConfigModelVersion(capabilities?.version)) {
    refuseModel(OPENCODE_MODEL_VERSION_REFUSAL)
  }
  return { command, env, legacy }
}

export async function prepareOpenCodeModelStartupInputs(
  options: StartupScope
): Promise<{ inputs: AgentStartupPlanInputs; launchConfig?: SleepingAgentLaunchConfig }> {
  const { inputs } = options
  if (inputs.agent !== 'opencode') {
    return { inputs }
  }
  const model = inputs.sessionOptions?.model
  const hasSessionOptions = Object.values(inputs.sessionOptions ?? {}).some(
    (value) => value !== undefined
  )
  if (!hasSessionOptions) {
    // A worker without an explicit model still races the TUI against the configured model
    // catalog. Wait on the provider its resolved config names, not on whichever model paints
    // first; only orchestration launches pay for the probe.
    const providerName = await resolveConfiguredProviderName(options)
    return providerName
      ? {
          inputs: {
            ...inputs,
            agentEnv: { ...inputs.agentEnv, ORCA_OPENCODE_EXPECTED_PROVIDER: providerName }
          }
        }
      : { inputs }
  }
  if (typeof model !== 'string' || model.trim().length === 0) {
    refuseModel()
  }
  if (
    Object.entries(inputs.sessionOptions ?? {}).some(
      ([key, value]) => key !== 'model' && value !== undefined
    ) ||
    inputs.isRemote ||
    options.isWsl ||
    inputs.platform !== process.platform ||
    options.signal?.aborted
  ) {
    refuseModel()
  }
  const { command, env, legacy } = await resolveOpenCodeModelLaunchRoute(options)
  if (legacy) {
    return { inputs }
  }
  if (inputs.agentArgs?.trim()) {
    refuseModel()
  }
  const executable = await resolveOpenCodeDirectModelExecutable({
    command,
    cwd: options.cwd,
    env
  }).catch(() => null)
  const context = executable
    ? await probeOpenCodeLaunchModelContext({
        executable,
        cwd: options.cwd,
        env,
        signal: options.signal
      }).catch(() => null)
    : null
  const configContent = resolveOpenCodeLaunchModelConfig({
    configContent: env.OPENCODE_CONFIG_CONTENT,
    primaryAgent: context?.primaryAgent,
    model
  })
  if (configContent === null) {
    refuseModel(OPENCODE_MODEL_CONFIG_REFUSAL)
  }
  // The model row names the provider by display name ("OpenCode Go"), not by id.
  const expectedEnv: Record<string, string> = {}
  const expectedProvider = modelProviderToken(model)
  if (expectedProvider) {
    expectedEnv.ORCA_OPENCODE_EXPECTED_PROVIDER = expectedProvider
  }
  return {
    inputs: {
      ...inputs,
      agentArgs: '--standalone',
      agentEnv: { ...inputs.agentEnv, OPENCODE_CONFIG_CONTENT: configContent, ...expectedEnv },
      sessionOptions: undefined
    },
    launchConfig: buildSleepingAgentLaunchConfig({
      agentCommand: command,
      agentArgs: inputs.agentArgs,
      agentEnv: { ...inputs.agentEnv, ...expectedEnv }
    })
  }
}

export async function buildExecutionHostAgentStartupPlan(
  options: StartupScope & {
    prompt: string
    promptDelivery?: 'auto-submit' | 'draft'
  }
) {
  const prepared = await prepareOpenCodeModelStartupInputs(options)
  if (prepared.launchConfig && options.promptDelivery === 'draft') {
    refuseModel()
  }
  const plan =
    options.promptDelivery === 'draft'
      ? buildAgentDraftLaunchPlan({ ...prepared.inputs, draft: options.prompt })
      : buildAgentStartupPlan({
          ...prepared.inputs,
          prompt: options.prompt,
          allowEmptyPromptLaunch: true
        })
  if (plan && prepared.launchConfig) {
    plan.launchConfig = prepared.launchConfig
    plan.sessionOptions = { ...options.inputs.sessionOptions }
  }
  return plan
}

export async function planExecutionHostStartupWithPromptCandidate(
  options: StartupScope & {
    prompt: string
    host: { shellName?: string; provesAgentInFront: boolean }
  }
): Promise<{ plan: AgentStartupPlan | null; promptCarried: boolean }> {
  const prepared = await prepareOpenCodeModelStartupInputs(options)
  const offered = planStartupWithPromptCandidate(prepared.inputs, options.prompt, options.host)
  if (offered.plan && prepared.launchConfig) {
    offered.plan.launchConfig = prepared.launchConfig
    offered.plan.sessionOptions = { ...options.inputs.sessionOptions }
  }
  return offered
}

export function assertOpenCodeModelLaunchPreferencesAbsent(
  agent: TuiAgent | undefined,
  preferences: Readonly<Record<string, unknown>> | undefined
): void {
  if (
    agent === 'opencode' &&
    Object.values(preferences ?? {}).some((value) => value !== undefined)
  ) {
    refuseModel()
  }
}
