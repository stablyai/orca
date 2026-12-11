// agent.launch shares desktop/mobile policy; absent --surface uses the host's Chat | CLI choice for the agent.

import { randomUUID } from 'node:crypto'
import type {
  AgentLaunchPrompt,
  AgentLaunchResult
} from '../../shared/agent-launch/contracts/agent-launch-intent'
import {
  AGENT_LAUNCH_SURFACES,
  type AgentLaunchSurface
} from '../../shared/agent-launch/contracts/agent-launch-surface'
import { checkAgentLaunchModelPreferences } from '../../shared/agent-launch/choices/agent-launch-model-preferences'
import {
  AGENT_LAUNCH_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_CHAT_OPTIONS_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_FAST_MODE_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_PROMPT_CARRY_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_LOCAL_PRESENTATION_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_REPLAY_REQUIRED_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_SURFACE_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_PI_MODEL_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_DSH_MODEL_RUNTIME_CAPABILITY
} from '../../shared/agent-launch/contracts/agent-launch-runtime-capability'
import { getAgentSessionOptionLaunchCatalog } from '../../shared/agent-session/options/agent-session-option-catalog'
import { composeAgentLaunchModel } from '../../shared/agent-session/options/launch/agent-session-option-launch'
import { createStructuredAgentSessionOperationId } from '../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { parseAgentSessionOperationTimestamp } from '../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import type { RuntimeStatus } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { TuiAgent } from '../../shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '../../shared/agent-launch/catalog/tui-agent-config'
import {
  getOptionalStringFlag,
  getRequiredStringFlag,
  getRequiredStringFlagAllowingEmpty,
  rejectValuelessFlag
} from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeClient } from '../runtime/client'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { withCliAgentLaunchRecovery } from './agent-launch-recovery'

type Flags = Map<string, string | boolean>

/** The host strips agent fields from the worktree.create payload. */
export type CliAgentLaunchTarget =
  | { kind: 'existing'; worktree: string }
  | { kind: 'create-worktree'; create: Record<string, unknown> }

export type CliAgentLaunch = {
  agent: TuiAgent
  prompt?: AgentLaunchPrompt
  sessionOptions?: Record<string, string>
  chatOptions?: Record<string, string>
  operationId?: string
  surface?: AgentLaunchSurface
}

function supportsLaunchFastMode(agent: TuiAgent): boolean {
  const catalog = getAgentSessionOptionLaunchCatalog(agent)
  if (!catalog) {
    return false
  }
  return (
    catalog.models.some((model) => model.options.some((option) => option.id === 'fastMode')) ||
    (catalog.unknownModelOptions?.some((option) => option.id === 'fastMode') ?? false)
  )
}

function readFastModeFlag(flags: Flags, agent: TuiAgent): 'true' | 'false' | undefined {
  if (!flags.has('fast-mode')) {
    return undefined
  }
  const value = getRequiredStringFlag(flags, 'fast-mode')
  if (value !== 'on' && value !== 'off') {
    throw new RuntimeClientError('invalid_argument', '--fast-mode must be one of: on, off')
  }
  if (!supportsLaunchFastMode(agent)) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--fast-mode is not supported for agent "${agent}"`
    )
  }
  return value === 'on' ? 'true' : 'false'
}

function readSurfaceFlag(flags: Flags): AgentLaunchSurface | undefined {
  if (!flags.has('surface')) {
    return undefined
  }
  const surface = getRequiredStringFlag(flags, 'surface')
  const known = AGENT_LAUNCH_SURFACES.find((candidate) => candidate === surface)
  if (!known) {
    throw new RuntimeClientError('invalid_argument', '--surface must be one of: chat, terminal')
  }
  return known
}

export function parseCliAgent(value: string): TuiAgent {
  if (!isTuiAgent(value)) {
    throw new RuntimeClientError('invalid_argument', `Unknown TUI agent "${value}"`)
  }
  return value
}

export function readCliAgentLaunch(
  flags: Flags,
  agent: TuiAgent,
  target: { createsWorktree: boolean }
): CliAgentLaunch {
  const surface = readSurfaceFlag(flags)
  const checked = checkAgentLaunchModelPreferences({
    agent,
    surface,
    model: getOptionalStringFlag(flags, 'model'),
    effort: getOptionalStringFlag(flags, 'effort'),
    createsWorktree: target.createsWorktree,
    // The execution host verifies an OpenCode model itself before it starts one.
    openCodeModelLaunchSupported: true
  })
  if ('refusal' in checked) {
    throw new RuntimeClientError(checked.refusal.code, checked.refusal.message)
  }
  const fastMode = readFastModeFlag(flags, agent)
  const model = checked.preferences?.model
  if (
    agent === 'cursor' &&
    model &&
    fastMode !== undefined &&
    composeAgentLaunchModel(agent, { ...checked.preferences, fastMode })?.endsWith('-fast') !==
      (fastMode === 'true')
  ) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Cursor model "${model}" cannot apply --fast-mode ${fastMode === 'true' ? 'on' : 'off'}.`
    )
  }
  const prompt = flags.get('prompt')
  rejectValuelessFlag(prompt, 'prompt')
  const operationId = flags.has('retry-launch')
    ? getRequiredStringFlagAllowingEmpty(flags, 'retry-launch')
    : undefined
  if (operationId !== undefined && parseAgentSessionOperationTimestamp(operationId) === null) {
    throw new RuntimeClientError('invalid_argument', 'Malformed --retry-launch operation ID')
  }
  const sessionOptions =
    checked.preferences || fastMode !== undefined
      ? {
          ...checked.preferences,
          ...(fastMode !== undefined ? { fastMode } : {})
        }
      : undefined
  return {
    agent,
    ...(surface ? { surface } : {}),
    ...(operationId ? { operationId } : {}),
    ...(typeof prompt === 'string' && prompt.trim()
      ? { prompt: { text: prompt, delivery: 'submit' as const } }
      : {}),
    ...(sessionOptions ? { sessionOptions } : {}),
    ...(fastMode !== undefined && sessionOptions ? { chatOptions: { ...sessionOptions } } : {})
  }
}

export function hasLaunchModelFlags(flags: Flags): boolean {
  return flags.has('model') || flags.has('effort') || flags.has('fast-mode')
}

// An older host strips `surface` and follows its own setting, so an explicit pick never reaches it.
export const SURFACE_UNSUPPORTED_MESSAGE =
  'This Orca host cannot start an agent as a chat or a terminal on request. Update Orca on the execution host, or omit --surface.'

export async function getAgentLaunchCapabilities(
  client: RuntimeClient
): Promise<readonly string[] | null> {
  const status = await client.call<RuntimeStatus>('status.get')
  const capabilities = status.result.capabilities ?? []
  return capabilities.includes(AGENT_LAUNCH_RUNTIME_CAPABILITY) ? capabilities : null
}

export async function callAgentLaunch(
  client: RuntimeClient,
  launch: CliAgentLaunch,
  request: { target: CliAgentLaunchTarget; presentation?: 'focused' | 'background' },
  capabilities: readonly string[],
  rawArgs?: readonly string[]
): Promise<RuntimeRpcSuccess<AgentLaunchResult & { operationId?: string }>> {
  const replaySupported = capabilities.includes(AGENT_LAUNCH_REPLAY_REQUIRED_RUNTIME_CAPABILITY)
  if (launch.operationId && !replaySupported) {
    throw new RuntimeClientError(
      'agent_session_operation_unknown',
      'This host cannot replay the earlier launch. Return to the original execution host; do not retry without --retry-launch.'
    )
  }
  if (launch.prompt && !capabilities.includes(AGENT_LAUNCH_PROMPT_CARRY_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Orca host cannot safely carry launch prompts. Update Orca on the execution host.'
    )
  }
  if (launch.surface && !capabilities.includes(AGENT_LAUNCH_SURFACE_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError('incompatible_runtime', SURFACE_UNSUPPORTED_MESSAGE)
  }
  if (
    launch.agent === 'pi' &&
    launch.sessionOptions &&
    !capabilities.includes(AGENT_LAUNCH_PI_MODEL_RUNTIME_CAPABILITY)
  ) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Orca host cannot start Pi on a chosen model. Update Orca on the execution host, or omit --model.'
    )
  }
  if (
    launch.agent === 'dsh' &&
    launch.sessionOptions &&
    !capabilities.includes(AGENT_LAUNCH_DSH_MODEL_RUNTIME_CAPABILITY)
  ) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Orca host cannot start DeepSeek Harness on a chosen model. Update Orca on the execution host, or omit --model.'
    )
  }
  if (
    launch.chatOptions &&
    (!capabilities.includes(AGENT_LAUNCH_CHAT_OPTIONS_RUNTIME_CAPABILITY) ||
      !capabilities.includes(AGENT_LAUNCH_FAST_MODE_RUNTIME_CAPABILITY))
  ) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Orca host cannot apply --fast-mode on launch. Update Orca on the execution host, or omit --fast-mode.'
    )
  }
  if (!capabilities.includes(AGENT_LAUNCH_LOCAL_PRESENTATION_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Orca host cannot honor CLI launch focus or background behavior. Update Orca on the execution host.'
    )
  }
  const operationId = replaySupported
    ? (launch.operationId ?? createStructuredAgentSessionOperationId(randomUUID))
    : undefined
  const params = {
    ...request,
    ...launch,
    ...(operationId ? { operationId } : {}),
    launchSource: 'cli'
  }
  const result = await withCliAgentLaunchRecovery(
    client.call<AgentLaunchResult>(operationId ? 'agent.launchReplay' : 'agent.launch', params),
    { operationId, replayed: launch.operationId !== undefined, rawArgs, params }
  )
  return { ...result, result: { ...result.result, ...(operationId ? { operationId } : {}) } }
}

export function formatAgentLaunch(result: AgentLaunchResult & { operationId?: string }): string {
  const { outcome, receipt } = result
  return [
    `agent: ${outcome.kind === 'structured' ? 'chat session' : 'terminal'}`,
    `handle: ${outcome.handle}`,
    ...(outcome.kind === 'structured' ? [`sessionId: ${outcome.sessionId}`] : []),
    `worktreeId: ${result.worktreeId}`,
    ...(result.operationId ? [`operationId: ${result.operationId}`] : []),
    `why: ${receipt.detail}`,
    ...(result.prompt ? [`prompt: ${result.prompt.outcome}`] : []),
    ...(result.warning ? [`warning: ${result.warning}`] : [])
  ].join('\n')
}
