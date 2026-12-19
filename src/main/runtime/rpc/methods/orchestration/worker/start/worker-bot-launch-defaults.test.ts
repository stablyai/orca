import { describe, expect, it } from 'vitest'
import {
  checkAgentLaunchModelPreferences,
  isStructuredOnlyWorkerLaunchPreferences
} from '../../../../../../../shared/agent-launch/choices/agent-launch-model-preferences'
import {
  createOrcaSessionId,
  formatOrcaSessionAddress
} from '../../../../../../../shared/agent-session/identity/orca-session-address'
import { narrowStructuredLaunchSeedOptions } from '../../../../../../../shared/native-chat/input/session-options/native-chat-session-option-defaults'
import { ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY } from '../../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import type { AgentLaunchIntent } from '../../../../../../../shared/agent-launch/contracts/agent-launch-intent'
import type { TuiAgent } from '../../../../../../../shared/agent-launch/catalog/tui-agent'
import type { OrchestrationSessionCaller } from '../../../../../orchestration/addressing/orchestration-caller-identity'
import { supportedStructuredSeedOptions } from '../../../../../agent-session/installation/structured-agent-runtime-metadata'
import { assertTerminalLaunchAdmissible } from '../../../../../../agent-launch/agent-launch-surface-factories'
import {
  resolveFederatedWorkerLaunchPreferences,
  resolveWorkerLaunchPreferences,
  settleWorkerLaunchPreferencesForMode
} from './launch/worker-launch-preferences'
import {
  prepareFederationAttachmentWorkerStart,
  prepareLocalWorkerStart
} from './launch/worker-start-validation'
import { withBotLaunchDefaults } from './worker-bot-launch-defaults'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import { FederationAttachStartParams } from '../../../../../../../shared/rpc-contract/orchestration/orchestration-federation-start-params'
import { WorkerStartParams } from '../../../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'

const sessionId = createOrcaSessionId(() => '11111111-1111-4111-8111-111111111111')
const bot = {
  folderWorkspaceId: 'bot-home',
  agent: 'cline' as const,
  launch: { model: 'cline-pass/deepseek-v4-pro', options: { effort: 'high' } }
}

const caller: OrchestrationSessionCaller = {
  address: formatOrcaSessionAddress(sessionId),
  terminalHandle: null,
  paneKey: null,
  orcaSessionId: sessionId,
  sessionId,
  workspaceId: 'folder:bot-home'
}

const runtime = {
  bots: { list: () => [bot] },
  resolveOrchestrationAgentLauncher: (selector: string) =>
    selector === 'cline-alias' ? 'cline' : selector
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the receiver reads only the launcher validator from the runtime.
const receiverRuntime = {
  validateOrchestrationAgentLauncher: () => {}
} as unknown as OrcaRuntimeService

describe('withBotLaunchDefaults', () => {
  it('follows a bot chat with the bot launch model for the same agent', () => {
    expect(withBotLaunchDefaults(runtime, caller, { agent: 'cline' })).toEqual({
      agent: 'cline',
      model: 'cline-pass/deepseek-v4-pro',
      effort: 'high',
      inheritedLaunchPreferences: true
    })
  })

  it('matches a launcher alias that resolves to the bot agent', () => {
    expect(withBotLaunchDefaults(runtime, caller, { agent: 'cline-alias' })).toMatchObject({
      model: 'cline-pass/deepseek-v4-pro',
      inheritedLaunchPreferences: true
    })
  })

  it('keeps an explicit model and effort', () => {
    const params = { agent: 'cline', model: 'other/model', effort: 'low' }
    expect(withBotLaunchDefaults(runtime, caller, params)).toBe(params)
  })

  it('does not lend the bot model to another agent', () => {
    const params = { agent: 'codex' }
    expect(withBotLaunchDefaults(runtime, caller, params)).toBe(params)
  })

  it('leaves a workspace that is not the bot home unchanged', () => {
    const params = { agent: 'cline' }
    expect(
      withBotLaunchDefaults(runtime, { ...caller, workspaceId: 'folder:other-home' }, params)
    ).toBe(params)
  })

  it('leaves a non-bot caller and a bot without a launch model unchanged', () => {
    const params = { agent: 'cline' }
    expect(withBotLaunchDefaults(runtime, undefined, params)).toBe(params)
    expect(
      withBotLaunchDefaults(
        { bots: { list: () => [{ ...bot, launch: undefined }] } },
        caller,
        params
      )
    ).toBe(params)
  })

  it('lets an inherited model through for an ACP agent without a launch catalog', () => {
    expect(
      checkAgentLaunchModelPreferences({
        agent: 'cline',
        model: 'cline-pass/deepseek-v4-pro',
        inheritedLaunchPreferences: true
      })
    ).toEqual({ preferences: { model: 'cline-pass/deepseek-v4-pro' } })
    expect(isStructuredOnlyWorkerLaunchPreferences('cline')).toBe(false)
  })

  it('still refuses an explicit model and a terminal inherited model for that agent', () => {
    expect(
      checkAgentLaunchModelPreferences({ agent: 'cline', model: 'cline-pass/deepseek-v4-pro' })
    ).toMatchObject({ refusal: { code: 'invalid_argument' } })
    expect(
      checkAgentLaunchModelPreferences({
        agent: 'cline',
        model: 'cline-pass/deepseek-v4-pro',
        surface: 'terminal',
        inheritedLaunchPreferences: true
      })
    ).toMatchObject({ refusal: { code: 'invalid_argument' } })
  })

  it('keeps the inherited model for a structured worker and drops it for a terminal one', () => {
    const launch = resolveWorkerLaunchPreferences({
      agent: 'cline',
      model: 'cline-pass/deepseek-v4-pro',
      inheritedLaunchPreferences: true
    })
    expect(launch.preferences).toEqual({ model: 'cline-pass/deepseek-v4-pro' })
    expect(
      settleWorkerLaunchPreferencesForMode('cline', 'structured', true, launch, undefined).launch
    ).toBe(launch)
    const terminal = settleWorkerLaunchPreferencesForMode(
      'cline',
      'terminal',
      true,
      launch,
      undefined
    )
    expect(terminal.launch.preferences).toBeUndefined()
    expect(terminal.warning).toContain('does not support launch-time model selection')
    expect(terminal.warning).not.toContain('Chat mode')
    expect(terminal.warning).not.toContain('retried worker')
  })

  it('keeps a terminal explicit model admissible for an agent without a launch catalog and still refuses a structured-only one', () => {
    const terminalIntent = (agent: TuiAgent): AgentLaunchIntent => ({
      agent,
      target: { kind: 'existing', worktree: 'id:wt' },
      sessionOptions: { model: 'model/from-config' }
    })
    expect(() => assertTerminalLaunchAdmissible(terminalIntent('cline'), 'terminal')).not.toThrow()
    expect(() => assertTerminalLaunchAdmissible(terminalIntent('dsh'), 'terminal')).toThrow(
      'Agent dsh only supports --model and --effort in Chat mode'
    )
  })

  it('keeps an inherited Cline model for the remote-owned host to settle by mode', () => {
    const result = resolveFederatedWorkerLaunchPreferences({
      params: {
        agent: 'cline',
        model: 'cline-pass/deepseek-v4-pro',
        effort: 'high',
        inheritedLaunchPreferences: true
      },
      createsWorktree: false,
      capabilities: [ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY],
      serverName: 'peer'
    })
    expect(result.model).toBe('cline-pass/deepseek-v4-pro')
    expect(result.effort).toBe('high')
    expect(result.warning).toBeUndefined()
  })

  it('sends a compatible catalog model through terminal federation', async () => {
    const plan = resolveFederatedWorkerLaunchPreferences({
      params: {
        agent: 'codex',
        model: 'gpt-5.2-codex',
        effort: 'high',
        inheritedLaunchPreferences: true,
        surface: 'terminal'
      },
      createsWorktree: false,
      capabilities: [ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY],
      serverName: 'peer'
    })
    expect(plan.warning).toBeUndefined()

    const params = FederationAttachStartParams.parse({
      dispatchId: 'ctx_dispatch0001',
      taskId: 'task_00000001',
      taskSpec: 'work',
      protocolVersion: 3,
      worktree: 'id:repo::worktree',
      agent: 'codex',
      model: plan.model,
      effort: plan.effort,
      inheritedLaunchPreferences: true
    })
    expect(params.inheritedLaunchPreferences).toBe(true)
    const prepared = await prepareFederationAttachmentWorkerStart({
      params,
      createsWorktree: false,
      runtime: receiverRuntime
    })
    expect(prepared.launch.preferences).toEqual({ model: 'gpt-5.2-codex', effort: 'high' })
  })

  it('settles an inherited Cline model on the federation receiver by terminal mode', async () => {
    const params = FederationAttachStartParams.parse({
      dispatchId: 'ctx_dispatch0001',
      taskId: 'task_00000001',
      taskSpec: 'work',
      protocolVersion: 3,
      worktree: 'id:repo::worktree',
      agent: 'cline',
      model: 'cline-pass/deepseek-v4-pro',
      effort: 'high',
      inheritedLaunchPreferences: true
    })
    expect(params.inheritedLaunchPreferences).toBe(true)
    const prepared = await prepareFederationAttachmentWorkerStart({
      params,
      createsWorktree: false,
      runtime: receiverRuntime
    })
    expect(prepared.agent).toBe('cline')
    expect(prepared.launch.preferences).toBeUndefined()
    expect(prepared.launch.warning).toContain('does not support launch-time model selection')
    expect(prepared.launch.receipt).toEqual({
      requested: { agent: 'cline', model: null, effort: null },
      effective: { agent: 'cline', model: null, effort: null }
    })
  })

  it('lets a structured remote-owned receiver keep the inherited Cline model under local mode rules', async () => {
    const params = WorkerStartParams.parse({
      task: 'task_00000001',
      from: 'term_coord',
      on: 'peer',
      worktree: 'id:repo::worktree',
      agent: 'cline',
      model: 'cline-pass/deepseek-v4-pro',
      effort: 'high',
      inheritedLaunchPreferences: true
    })
    expect(params.inheritedLaunchPreferences).toBe(true)
    const prepared = await prepareLocalWorkerStart({
      params,
      createsWorktree: false,
      runtime: receiverRuntime
    })
    expect(prepared.launch.preferences).toEqual({
      model: 'cline-pass/deepseek-v4-pro',
      effort: 'high'
    })
    const structured = settleWorkerLaunchPreferencesForMode(
      'cline',
      'structured',
      params.inheritedLaunchPreferences,
      prepared.launch,
      prepared.launch.warning
    )
    expect(structured.launch.preferences).toEqual({
      model: 'cline-pass/deepseek-v4-pro',
      effort: 'high'
    })
    expect(structured.warning).toBeUndefined()
    const terminal = settleWorkerLaunchPreferencesForMode(
      'cline',
      'terminal',
      params.inheritedLaunchPreferences,
      prepared.launch,
      prepared.launch.warning
    )
    expect(terminal.launch.preferences).toBeUndefined()
    expect(terminal.warning).toContain('does not support launch-time model selection')
  })

  it('keeps the model in the structured seed Cline accepts', () => {
    const seed = narrowStructuredLaunchSeedOptions({ model: 'cline-pass/deepseek-v4-pro' })
    expect(seed).toEqual({ model: 'cline-pass/deepseek-v4-pro' })
    expect(supportedStructuredSeedOptions('cline', seed)).toEqual({
      model: 'cline-pass/deepseek-v4-pro'
    })
  })
})
