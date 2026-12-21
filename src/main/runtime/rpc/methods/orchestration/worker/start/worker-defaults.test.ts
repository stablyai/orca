import { structuredLaunchModelSeedOptions } from '../../../../../../../shared/native-chat/input/session-options/native-chat-session-option-defaults'
import { resolveAgentSessionOptionLaunch } from '../../../../../../../shared/agent-session/options/launch/agent-session-option-launch'
import { describe, expect, it } from 'vitest'
import {
  createOrcaSessionId,
  formatOrcaSessionAddress
} from '../../../../../../../shared/agent-session/identity/orca-session-address'
import { folderWorkspaceKey } from '../../../../../../../shared/workspace/identity/workspace-scope'
import type { OrchestrationSessionCaller } from '../../../../../orchestration/addressing/orchestration-caller-identity'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import { resolveWorkerLaunchPreferences } from './launch/worker-launch-preferences'
import { resolveLocalWorkerStartLaunch } from './launch/worker-opencode-model-preflight'
import { preflightWorkerLaunchMode } from './launch/worker-agent-host-preflight'
import { coordinatorCodexWorkerTier, withBotWorkerDefaults } from './worker-defaults'
import type { WorkerStartInput } from './worker-start-input'

const sessionId = createOrcaSessionId(() => '4debffee-51a2-47cb-a888-9b487ac8d604')
const caller: OrchestrationSessionCaller = {
  sessionId,
  orcaSessionId: sessionId,
  address: formatOrcaSessionAddress(sessionId),
  workspaceId: folderWorkspaceKey('bot-home'),
  paneKey: null,
  terminalHandle: null
}

function launch(
  options: Record<string, string>,
  flags: Partial<WorkerStartInput> = {},
  agentsModel?: string
) {
  const runtime: Parameters<typeof withBotWorkerDefaults>[0] = {
    bots: {
      enabled: () => true,
      list: () => [
        { folderWorkspaceId: 'bot-home', agent: 'codex', launch: { options: { effort: 'high' } } }
      ]
    },
    requireStore: () => ({
      getSettings: () => ({
        agentLaunchChoices: agentsModel ? { codex: { model: agentsModel, options: {} } } : {}
      })
    })
  }
  const params = withBotWorkerDefaults(
    runtime,
    { from: caller.address, agent: 'codex', ...flags },
    caller,
    (id) => (id === sessionId ? { provider: 'codex', options } : null)
  )
  return resolveWorkerLaunchPreferences({
    agent: params.agent === 'claude' ? 'claude' : 'codex',
    model: params.model,
    effort: params.effort
  }).preferences
}

describe('bot worker launch choices', () => {
  it('inherits the parent chat model and effort ahead of the bot and Agents defaults', () => {
    expect(launch({ model: 'gpt-6.2-sol', effort: 'medium' }, {}, 'gpt-5.2-codex')).toEqual({
      model: 'gpt-6.2-sol',
      effort: 'medium'
    })
  })

  it('uses the inherited Agents model when available and avoids an orphan effort otherwise', () => {
    expect(launch({ effort: 'medium' }, {}, 'gpt-5.2-codex')).toEqual({
      model: 'gpt-5.2-codex',
      effort: 'medium'
    })
    expect(launch({ effort: 'medium' })).toBeUndefined()
  })

  it('preserves explicit launch choices and keeps model-bound choices within the provider', () => {
    const options = { model: 'gpt-6.2-sol', effort: 'medium' }
    expect(launch(options, { model: 'gpt-5.2-codex', effort: 'low' })).toEqual({
      model: 'gpt-5.2-codex',
      effort: 'low'
    })
    expect(launch(options, { model: 'gpt-5.2-codex' })).toEqual({ model: 'gpt-5.2-codex' })
    expect(launch(options, { effort: 'low' })).toEqual({ model: 'gpt-6.2-sol', effort: 'low' })
    expect(launch(options, { agent: 'claude' })).toBeUndefined()
  })
})

describe('Antigravity Helium worker launch choices', () => {
  const runtime: Parameters<typeof withBotWorkerDefaults>[0] = {
    bots: {
      enabled: () => true,
      list: () => [{ folderWorkspaceId: 'bot-home', agent: 'antigravity' }]
    },
    requireStore: () => ({ getSettings: () => ({}) })
  }

  function inherited(model: string, effort: string) {
    const params = withBotWorkerDefaults(
      runtime,
      { from: caller.address, agent: 'antigravity' },
      caller,
      () => ({ provider: 'antigravity', options: { model, effort } })
    )
    return resolveWorkerLaunchPreferences({ ...params, agent: 'antigravity' })
  }

  it.each(['gemini-helium', 'gemini-helium-xhigh'])(
    'preserves xhigh for %s through explicit and inherited launches',
    (model) => {
      const preferences = { model, effort: 'xhigh' }
      expect(inherited(model, 'xhigh').preferences).toEqual(preferences)
      expect(
        resolveWorkerLaunchPreferences({ agent: 'antigravity', ...preferences }).preferences
      ).toEqual(preferences)
      expect(resolveAgentSessionOptionLaunch('antigravity', preferences, [], false).args).toEqual([
        '--model',
        model,
        '--effort',
        'xhigh'
      ])
    }
  )

  it('falls back for unsupported inherited efforts and rejects explicit requests for them', () => {
    for (const [model, effort] of [
      ['gemini-helium', 'max'],
      ['gemini-3.1-pro', 'xhigh']
    ]) {
      const launch = inherited(model, effort)
      expect(launch.preferences).toBeUndefined()
      expect(launch.warning).toContain(`model ${model} does not support effort ${effort}`)
      expect(() => resolveWorkerLaunchPreferences({ agent: 'antigravity', model, effort })).toThrow(
        `model ${model} does not support effort ${effort}`
      )
    }
  })
})

describe('OpenCode bot worker placement', () => {
  const model = 'anthropic/claude-sonnet-4-5'
  const probeRefusal = new OrchestrationError(
    'capability_unsupported',
    'OpenCode probe refused model.'
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these are the runtime members used by local preflight.
  const runtime = {
    bots: {
      enabled: () => true,
      list: () => [
        { folderWorkspaceId: 'bot-home', agent: 'opencode', launch: { model, options: {} } }
      ]
    },
    requireStore: () => ({ getSettings: () => ({}) }),
    validateOrchestrationAgentLauncher: () => {},
    resolveOrchestrationAgentLauncher: () => 'opencode',
    probeOrchestrationOpenCodeModelLaunchSupport: async () => {
      throw probeRefusal
    }
  } as unknown as OrcaRuntimeService

  function preflight(worktree: 'new-child' | 'current', flags: Partial<WorkerStartInput> = {}) {
    return resolveLocalWorkerStartLaunch({
      runtime,
      params: { from: caller.address, agent: 'opencode', worktree, ...flags },
      createsWorktree: worktree === 'new-child',
      existingWorktree: 'id:test-worktree',
      launchingCaller: caller,
      targetLabel: { flag: '--worktree', value: worktree },
      resolveTarget: async () => ({ worktree })
    })
  }

  it('drops the inherited OpenCode model when the placement or host cannot use it', async () => {
    for (const [placement, reason] of [
      ['new-child', 'OpenCode model selection requires an existing worktree'],
      ['current', 'OpenCode probe refused model']
    ] as const) {
      const start = await preflight(placement)
      expect(start.launch.preferences).toBeUndefined()
      expect(start.warning).toContain(reason)
    }
  })

  it('keeps either explicit option strict when the placement cannot use it', async () => {
    for (const flags of [{ model }, { effort: 'high' }]) {
      await expect(preflight('new-child', flags)).rejects.toMatchObject({
        code: 'capability_unsupported'
      })
      await expect(preflight('current', flags)).rejects.toBe(probeRefusal)
    }
  })
})

it('drops inherited chat-only preferences when the worker starts in terminal mode', async () => {
  const model = 'deepseek-official/deepseek-v4-pro'
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: terminal preflight only reads these runtime members.
  const runtime = {
    bots: {
      enabled: () => true,
      list: () => [{ folderWorkspaceId: 'bot-home', agent: 'dsh', launch: { model, options: {} } }]
    },
    requireStore: () => ({ getSettings: () => ({}) }),
    validateOrchestrationAgentLauncher: () => {}
  } as unknown as OrcaRuntimeService
  const params = { from: caller.address, agent: 'dsh', worktree: 'current' }
  const settle = async (flags: Partial<WorkerStartInput>) => {
    const startParams = { ...params, ...flags }
    const resolvedLaunch = await resolveLocalWorkerStartLaunch({
      runtime,
      params: startParams,
      createsWorktree: false,
      existingWorktree: 'id:test-worktree',
      launchingCaller: caller,
      targetLabel: { flag: '--worktree', value: 'current' },
      resolveTarget: async () => ({ worktree: 'current' })
    })
    return preflightWorkerLaunchMode({
      runtime,
      params: startParams,
      agent: resolvedLaunch.agent,
      chat: null,
      mode: { mode: 'terminal', preferred: 'terminal', reason: 'requested', detail: '' },
      resolvedLaunch
    })
  }
  const start = await settle({})
  expect(start.launch.preferences).toBeUndefined()
  expect(start.warning).toContain('only supports --model and --effort in Chat mode')
  await expect(settle({ effort: 'high' })).rejects.toMatchObject({ code: 'capability_unsupported' })
})

describe('Codex worker speed', () => {
  const settings = { agentLaunchChoices: { codex: { options: { serviceTier: 'fast' } } } }
  const params = { from: caller.address, agent: 'codex', model: 'gpt-6.2-sol', effort: 'medium' }

  it.each<{ options: Record<string, string>; expected: string }>([
    { options: { serviceTier: 'fast' }, expected: 'fast' },
    { options: { serviceTier: 'default' }, expected: 'default' },
    { options: {}, expected: 'default' }
  ])(
    'starts at $expected with parent options $options over an Agents Fast default',
    ({ options, expected }) => {
      const host: NonNullable<Parameters<typeof coordinatorCodexWorkerTier>[2]> = {
        deps: {
          store: { getRecord: () => ({ provider: 'codex', options }) },
          adapter: {}
        }
      }
      const serviceTier = coordinatorCodexWorkerTier(params, caller, host) ?? ''
      expect(serviceTier).toBe(expected)
      const seed = structuredLaunchModelSeedOptions(settings, 'codex', {
        model: params.model,
        serviceTier
      })
      expect(seed.serviceTier).toBe(expected)
      const terminal = resolveAgentSessionOptionLaunch(
        'codex',
        { model: params.model, serviceTier },
        [],
        false
      )
      expect(terminal.appliedValues.serviceTier).toBe(expected)
      expect(coordinatorCodexWorkerTier(params, undefined, host)).toBeUndefined()
      expect(
        coordinatorCodexWorkerTier({ ...params, agent: 'claude' }, caller, host)
      ).toBeUndefined()
    }
  )
})
