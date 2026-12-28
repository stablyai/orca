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
import {
  isOpenCodeLaunchEffort,
  resolveOpenCodeLaunchModelConfig
} from './opencode-launch-model-config'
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
import { getOpenCodeLaunchExecutable } from './opencode-launch-capabilities'
import { probeOpenCodeCliVersion } from './opencode-cli-version'
import { resolveCommandOnLocalPath } from '../../command-path/command-path-resolver'
import { refreshAgentCommandSearchPath } from '../../command-path/agent-detection-shell-path'
import { hasPathSeparatorToken } from '../../../shared/agent-launch/installation/managed-agent-command-token'
import { resolveOpenCodeDirectModelExecutable } from './opencode-model-executable'
import {
  OPENCODE_MODEL_CONFIG_REFUSAL,
  OPENCODE_MODEL_NOT_FOUND_REFUSAL,
  OPENCODE_MODEL_TRANSPORT_REFUSAL,
  OPENCODE_MODEL_VERSION_REFUSAL,
  OPENCODE_MODEL_VERSION_UNREADABLE_REFUSAL
} from '../../../shared/agent-launch/choices/agent-launch-model-preferences'

import type { PlanVibeCatalogCheck } from '../../runtime/terminal/launch/mistral-vibe/vibe-terminal-model'

type StartupScope = {
  planVibeCatalogCheck?: PlanVibeCatalogCheck
  inputs: AgentStartupPlanInputs
  cwd: string
  accountEnv?: Readonly<Record<string, string>>
  isWsl?: boolean
  hostIdentity?: string
  signal?: AbortSignal
}

function refuseModel(message = OPENCODE_MODEL_TRANSPORT_REFUSAL): never {
  throw new OrchestrationError('capability_unsupported', message)
}

export async function resolveOpenCodeModelLaunchRoute(
  options: Pick<StartupScope, 'inputs' | 'cwd' | 'hostIdentity'>
) {
  const { inputs } = options
  const command =
    inputs.cmdOverrides.opencode ||
    getTuiAgentLaunchCommand(TUI_AGENT_CONFIG.opencode, inputs.platform)
  const executable = getOpenCodeLaunchExecutable(command, 'opencode')
  const resolveLaunch = async () => {
    const env: Record<string, string> = {}
    for (const [key, value] of Object.entries({ ...process.env, ...inputs.agentEnv })) {
      if (value !== undefined) {
        env[key] = value
      }
    }
    applyManagedDataAccountEnvironment(env, { launchAgent: 'opencode' })
    const executablePath = executable
      ? await resolveCommandOnLocalPath(executable, { env, cwd: options.cwd })
      : null
    return { env, executablePath }
  }
  let launch = await resolveLaunch()
  if (!launch.executablePath && executable && !hasPathSeparatorToken(executable)) {
    // Orca's PATH can lag the terminal's: a pending or failed startup probe, or a CLI installed since.
    await refreshAgentCommandSearchPath('if-idle')
    launch = await resolveLaunch()
  }
  const { env, executablePath } = launch
  if (!executablePath) {
    refuseModel(OPENCODE_MODEL_NOT_FOUND_REFUSAL)
  }
  const capabilities = await probeOpenCodeCliVersion({
    executablePath,
    env,
    cwd: options.cwd,
    hostIdentity: options.hostIdentity
  }).catch(() => null)
  const version = capabilities?.version
  if (!version) {
    refuseModel(OPENCODE_MODEL_VERSION_UNREADABLE_REFUSAL)
  }
  const legacy = isVerifiedOpenCodeLegacyModelVersion(version)
  if (!legacy && !isVerifiedOpenCodeConfigModelVersion(version)) {
    refuseModel(OPENCODE_MODEL_VERSION_REFUSAL)
  }
  return { command, env, legacy }
}

export async function prepareOpenCodeModelStartupInputs(
  options: StartupScope
): Promise<{ inputs: AgentStartupPlanInputs; launchConfig?: SleepingAgentLaunchConfig }> {
  const { inputs } = options
  const model = inputs.sessionOptions?.model
  if (
    inputs.agent !== 'opencode' ||
    !Object.values(inputs.sessionOptions ?? {}).some((value) => value !== undefined)
  ) {
    return { inputs }
  }
  if (typeof model !== 'string' || model.trim().length === 0) {
    refuseModel()
  }
  const effort = inputs.sessionOptions?.effort
  if (
    (effort !== undefined && (!isOpenCodeLaunchEffort(effort) || model.includes('#'))) ||
    Object.entries(inputs.sessionOptions ?? {}).some(
      ([key, value]) => key !== 'model' && key !== 'effort' && value !== undefined
    ) ||
    inputs.isRemote ||
    options.isWsl ||
    inputs.platform !== process.platform ||
    options.signal?.aborted
  ) {
    refuseModel()
  }
  const { command, env, legacy } = await resolveOpenCodeModelLaunchRoute(options)
  // 1.x takes the model as a bare -m flag with no variant route.
  if (legacy) {
    return effort === undefined || effort === 'default'
      ? { inputs }
      : refuseModel(OPENCODE_MODEL_VERSION_REFUSAL)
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
    model,
    effort
  })
  if (configContent === null) {
    refuseModel(OPENCODE_MODEL_CONFIG_REFUSAL)
  }
  return {
    inputs: {
      ...inputs,
      agentArgs: '--standalone',
      agentEnv: { ...inputs.agentEnv, OPENCODE_CONFIG_CONTENT: configContent },
      sessionOptions: undefined
    },
    launchConfig: buildSleepingAgentLaunchConfig({
      agentCommand: command,
      agentArgs: inputs.agentArgs,
      agentEnv: inputs.agentEnv
    })
  }
}

export async function prepareExecutionHostStartupInputs(
  options: StartupScope
): Promise<{ inputs: AgentStartupPlanInputs; launchConfig?: SleepingAgentLaunchConfig }> {
  const { agent, agentArgs, sessionOptions } = options.inputs
  if (
    agent === 'mistral-vibe' &&
    (agentArgs || sessionOptions?.model !== undefined || sessionOptions?.effort !== undefined)
  ) {
    const { prepareVibeTerminalModel } =
      await import('../../runtime/terminal/launch/mistral-vibe/vibe-terminal-model')
    return { inputs: await prepareVibeTerminalModel(options) }
  }
  return prepareOpenCodeModelStartupInputs(options)
}

export async function buildExecutionHostAgentStartupPlan(
  options: StartupScope & {
    prompt: string
    promptDelivery?: 'auto-submit' | 'draft'
  }
) {
  const prepared = await prepareExecutionHostStartupInputs(options)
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
  const prepared = await prepareExecutionHostStartupInputs(options)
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
