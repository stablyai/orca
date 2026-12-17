// agent.launch shares desktop/mobile policy; absent --surface uses the host's Chat | CLI choice for the agent.

import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { randomUUID } from 'node:crypto'
import { hasStructuredSessionMarker } from '../../shared/agent-launch/environment/structured-session-marker'
import { readInjectedAgentSessionId } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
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
  AGENT_LAUNCH_PI_MODEL_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_DSH_MODEL_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_OPENCODE2_MODEL_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_ANTIGRAVITY_LISTED_EFFORT_RUNTIME_CAPABILITY
} from '#shared/agent-launch/contracts/agent-launch-runtime-capability'
import { ANTIGRAVITY_EFFORT_LEVELS } from '#shared/agent-session/options/catalog-providers/agent-session-option-catalog-antigravity'
import { createStructuredAgentSessionOperationId } from '#shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { parseAgentSessionOperationTimestamp } from '#shared/agent-session/lifecycle/operations/agent-session-host-authority'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import {
  getOptionalPromptFlag,
  getOptionalStringFlag,
  getRequiredStringFlag,
  getRequiredStringFlagAllowingEmpty
} from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeClient } from '../runtime/client'
import type { RuntimeRpcSuccess } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import { withMemberSelectionCheck } from '../workspaces/worktree-create-capabilities'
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
}

export type CliAgentLaunchResult = AgentLaunchResult & {
  operationId?: string
  reporting: { automatic: false; guideCommand: string }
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
  if (
    prompt !== undefined &&
    operationId === undefined &&
    flags.get('standalone') !== true &&
    (readInjectedAgentSessionId() || hasStructuredSessionMarker())
  ) {
    throw new RuntimeClientError(
      'invalid_argument',
      'No agent was launched. This command opens an independent session with no automatic report. ' +
        'For delegated work, run orca skills get orchestration and use orca orchestration worker-start. ' +
        'Use --standalone only if the user explicitly wants an independent chat or a one-way handoff.'
    )
  }
  return {
    agent,
    ...(surface ? { surface } : {}),
    ...(operationId ? { operationId } : {}),
    ...(prompt !== undefined ? { prompt: { text: prompt, delivery: 'submit' as const } } : {}),
    ...(checked.preferences ? { sessionOptions: { ...checked.preferences } } : {})
  }
}

export function hasLaunchModelFlags(flags: Flags): boolean {
  return flags.has('model') || flags.has('effort')
}

export function readCliLaunchSurface(flags: Flags): AgentLaunchSurface | undefined {
  return readSurfaceFlag(flags)
}

export function readCliCustomCliLaunch(flags: Flags): { prompt?: string } {
  const surface = readSurfaceFlag(flags)
  if (surface === 'chat') {
    throw new RuntimeClientError(
      'invalid_argument',
      'Custom CLI agents launch in a terminal. Omit --surface or pass --surface terminal.'
    )
  }
  if (hasLaunchModelFlags(flags)) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Custom CLI agents do not support --model or --effort. Put model flags in the custom CLI agent Arguments in Settings → Agents.'
    )
  }
  if (flags.has('retry-launch')) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--retry-launch is not supported for custom CLI agents.'
    )
  }
  const prompt = getOptionalPromptFlag(flags)
  return prompt !== undefined ? { prompt } : {}
}

export function readCliCustomAcpLaunch(flags: Flags): {
  prompt?: string
  model?: string
  effort?: string
} {
  const surface = readSurfaceFlag(flags)
  if (surface === 'terminal') {
    throw new RuntimeClientError(
      'invalid_argument',
      'Custom ACP agents launch in Chat UI. Omit --surface or pass --surface chat.'
    )
  }
  if (flags.has('retry-launch')) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--retry-launch is not supported for custom ACP agents.'
    )
  }
  const prompt = getOptionalPromptFlag(flags)
  const model = getOptionalStringFlag(flags, 'model')
  const effort = getOptionalStringFlag(flags, 'effort')
  return {
    ...(prompt !== undefined ? { prompt } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(effort !== undefined ? { effort } : {})
  }
}

// An older host strips `surface` and follows its own setting, so an explicit pick never reaches it.
export const SURFACE_UNSUPPORTED_MESSAGE =
  'This Orca host cannot start an agent as a chat or a terminal on request. Update Orca on the execution host, or omit --surface.'

export async function getAgentLaunchCapabilities(
  client: RuntimeClient
): Promise<readonly string[] | null> {
  const status = await client.call('status.get')
  const capabilities = status.result.capabilities ?? []
  return capabilities.includes(AGENT_LAUNCH_RUNTIME_CAPABILITY) ? capabilities : null
}

export async function callAgentLaunch(
  client: RuntimeClient,
  launch: CliAgentLaunch,
  request: { target: CliAgentLaunchTarget; presentation?: 'focused' | 'background' },
  capabilities: readonly string[],
  rawArgs?: readonly string[]
): Promise<RuntimeRpcSuccess<CliAgentLaunchResult>> {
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
    launch.agent === 'opencode2' &&
    launch.sessionOptions &&
    !capabilities.includes(AGENT_LAUNCH_OPENCODE2_MODEL_RUNTIME_CAPABILITY)
  ) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Orca host cannot start OpenCode 2 on a chosen model. Update Orca on the execution host, or omit --model.'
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
    client.call<RpcResultByMethod['agent.launch' | 'agent.launchReplay']>(
      operationId ? 'agent.launchReplay' : 'agent.launch',
      params,
      request.target.kind === 'create-worktree'
        ? withMemberSelectionCheck(request.target.create, params)
        : undefined
    ),
    { operationId, replayed: launch.operationId !== undefined, rawArgs, params }
  )
  return {
    ...result,
    result: {
      ...result.result,
      ...(operationId ? { operationId } : {}),
      reporting: { automatic: false, guideCommand: 'orca skills get orchestration' }
    }
  }
}

export function formatAgentLaunch(result: CliAgentLaunchResult): string {
  const { outcome, receipt } = result
  return [
    `agent: ${outcome.kind === 'structured' ? 'chat session' : 'terminal'}`,
    `handle: ${outcome.handle}`,
    ...(outcome.kind === 'structured' ? [`sessionId: ${outcome.sessionId}`] : []),
    `worktreeId: ${result.worktreeId}`,
    ...(result.operationId ? [`operationId: ${result.operationId}`] : []),
    `why: ${receipt.detail}`,
    ...(result.prompt ? [`prompt: ${result.prompt.outcome}`] : []),
    `reporting: independent launch; completion is not automatically reported to the caller. For report-back workers, run ${result.reporting.guideCommand}.`,
    ...(result.warning ? [`warning: ${result.warning}`] : [])
  ].join('\n')
}
