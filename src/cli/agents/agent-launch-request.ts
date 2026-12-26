// agent.launch shares desktop/mobile policy; absent --surface uses the host's Chat | CLI choice for the agent.

import { randomUUID } from 'node:crypto'
import type {
  AgentLaunchPrompt,
  AgentLaunchResult
} from '#shared/agent-launch/contracts/agent-launch-intent'
import {
  AGENT_LAUNCH_SURFACES,
  type AgentLaunchSurface
} from '#shared/agent-launch/contracts/agent-launch-surface'
import { checkAgentLaunchModelPreferences } from '#shared/agent-launch/choices/agent-launch-model-preferences'
import {
  AGENT_LAUNCH_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_PROMPT_CARRY_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_LOCAL_PRESENTATION_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_REPLAY_REQUIRED_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_SURFACE_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_STRICT_SURFACE_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_PI_MODEL_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_DSH_MODEL_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_ANTIGRAVITY_LISTED_EFFORT_RUNTIME_CAPABILITY
} from '#shared/agent-launch/contracts/agent-launch-runtime-capability'
import { ANTIGRAVITY_EFFORT_LEVELS } from '#shared/agent-session/options/catalog-providers/agent-session-option-catalog-antigravity'
import { createStructuredAgentSessionOperationId } from '#shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { parseAgentSessionOperationTimestamp } from '#shared/agent-session/lifecycle/operations/agent-session-host-authority'
import type { RuntimeStatus } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import {
  getOptionalPromptFlag,
  getOptionalStringFlag,
  getRequiredStringFlag,
  getRequiredStringFlagAllowingEmpty
} from '../arguments/flags'
import { RuntimeClientError, type RuntimeCallOptions } from '../runtime/connection/types'
import type { RuntimeClient } from '../runtime/client'
import type { RuntimeRpcSuccess } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  readStatusCapabilities,
  withMemberSelectionCheck
} from '../workspaces/worktree-create-capabilities'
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
  operationId?: string
  surface?: AgentLaunchSurface
  noFallback?: boolean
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

function checkModelPreferences(args: Parameters<typeof checkAgentLaunchModelPreferences>[0]) {
  const checked = checkAgentLaunchModelPreferences(args)
  if ('refusal' in checked) {
    throw new RuntimeClientError(checked.refusal.code, checked.refusal.message)
  }
  return checked
}

export function readCliAgentLaunch(
  flags: Flags,
  agent: TuiAgent,
  target: { createsWorktree: boolean }
): CliAgentLaunch {
  const surface = readSurfaceFlag(flags)
  const noFallback = readNoFallbackFlag(flags, surface)
  const checked = checkModelPreferences({
    agent,
    surface,
    model: getOptionalStringFlag(flags, 'model'),
    effort: getOptionalStringFlag(flags, 'effort'),
    createsWorktree: target.createsWorktree,
    // The execution host verifies an OpenCode model itself before it starts one.
    openCodeModelLaunchSupported: true,
    // It also checks an Antigravity effort against its own listing.
    listedEfforts: agent === 'antigravity' ? ANTIGRAVITY_EFFORT_LEVELS : undefined
  })
  const prompt = getOptionalPromptFlag(flags)
  const operationId = flags.has('retry-launch')
    ? getRequiredStringFlagAllowingEmpty(flags, 'retry-launch')
    : undefined
  if (operationId !== undefined && parseAgentSessionOperationTimestamp(operationId) === null) {
    throw new RuntimeClientError('invalid_argument', 'Malformed --retry-launch operation ID')
  }
  return {
    agent,
    ...(surface ? { surface } : {}),
    ...(noFallback ? { noFallback: true } : {}),
    ...(operationId ? { operationId } : {}),
    ...(prompt !== undefined ? { prompt: { text: prompt, delivery: 'submit' as const } } : {}),
    ...(checked.preferences ? { sessionOptions: { ...checked.preferences } } : {})
  }
}

function readNoFallbackFlag(flags: Flags, surface: AgentLaunchSurface | undefined): boolean {
  const noFallback = flags.get('no-fallback') === true
  if (noFallback && surface !== 'chat') {
    throw new RuntimeClientError('invalid_argument', '--no-fallback requires --surface chat.')
  }
  return noFallback
}

export function hasLaunchModelFlags(flags: Flags): boolean {
  return flags.has('model') || flags.has('effort')
}

// An older host strips `surface` and follows its own setting, so an explicit pick never reaches it.
export const SURFACE_UNSUPPORTED_MESSAGE =
  'This Orca host cannot start an agent as a chat or a terminal on request. Update Orca on the execution host, or omit --surface.'

export const NO_FALLBACK_UNSUPPORTED_MESSAGE =
  'This Orca host cannot enforce strict chat-only launches without terminal fallback. Update Orca on the execution host, or omit --no-fallback.'

const NO_FALLBACK_RETRY_UNSUPPORTED_MESSAGE =
  'This Orca host cannot enforce strict chat-only launches without terminal fallback. Return to the original execution host or update Orca on the execution host; do not drop --no-fallback on a retry.'

function assertNoFallbackSupported(
  capabilities: readonly string[] | null,
  operationId?: string
): void {
  if (
    capabilities &&
    capabilities.includes(AGENT_LAUNCH_SURFACE_RUNTIME_CAPABILITY) &&
    capabilities.includes(AGENT_LAUNCH_STRICT_SURFACE_RUNTIME_CAPABILITY)
  ) {
    return
  }
  if (operationId) {
    throw new RuntimeClientError(
      'agent_session_operation_unknown',
      NO_FALLBACK_RETRY_UNSUPPORTED_MESSAGE,
      {
        effectsApplied: false,
        requestSent: false,
        launchOutcome: 'unknown',
        operationId
      }
    )
  }
  throw new RuntimeClientError('incompatible_runtime', NO_FALLBACK_UNSUPPORTED_MESSAGE, {
    effectsApplied: false,
    requestSent: false
  })
}

function withNoFallbackCheck(
  launch: Pick<CliAgentLaunch, 'noFallback' | 'operationId'>,
  params: unknown,
  options?: RuntimeCallOptions
): RuntimeCallOptions | undefined {
  if (!launch.noFallback) {
    return options
  }
  const selection = options?.requestSelection
  return {
    ...options,
    requestSelection: {
      ...selection,
      separateSocketRefusal:
        'A relayed WSL host cannot guarantee --no-fallback. Run this command directly on the WSL host.',
      paramsForStatus(raw) {
        assertNoFallbackSupported(readStatusCapabilities(raw), launch.operationId)
        return selection ? selection.paramsForStatus(raw) : params
      }
    }
  }
}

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
  assertAgentLaunchCapabilities(launch, capabilities, replaySupported)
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
    client.call<AgentLaunchResult>(
      operationId ? 'agent.launchReplay' : 'agent.launch',
      params,
      buildAgentLaunchCallOptions(launch, request.target, params)
    ),
    { operationId, replayed: launch.operationId !== undefined, rawArgs, params }
  )
  return { ...result, result: { ...result.result, ...(operationId ? { operationId } : {}) } }
}

function assertAgentLaunchCapabilities(
  launch: CliAgentLaunch,
  capabilities: readonly string[],
  replaySupported: boolean
): void {
  if (launch.operationId && !replaySupported) {
    throw new RuntimeClientError(
      'agent_session_operation_unknown',
      'This host cannot replay the earlier launch. Return to the original execution host; do not retry without --retry-launch.'
    )
  }
  if (launch.noFallback) {
    assertNoFallbackSupported(capabilities, launch.operationId)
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
    launch.agent === 'antigravity' &&
    !capabilities.includes(AGENT_LAUNCH_ANTIGRAVITY_LISTED_EFFORT_RUNTIME_CAPABILITY)
  ) {
    // An older host drops a level outside the built-in list without a word.
    checkModelPreferences({ agent: launch.agent, ...launch.sessionOptions })
  }
  if (!capabilities.includes(AGENT_LAUNCH_LOCAL_PRESENTATION_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Orca host cannot honor CLI launch focus or background behavior. Update Orca on the execution host.'
    )
  }
}

function buildAgentLaunchCallOptions(
  launch: CliAgentLaunch,
  target: CliAgentLaunchTarget,
  params: unknown
): RuntimeCallOptions | undefined {
  return withNoFallbackCheck(
    launch,
    params,
    target.kind === 'create-worktree' ? withMemberSelectionCheck(target.create, params) : undefined
  )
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
