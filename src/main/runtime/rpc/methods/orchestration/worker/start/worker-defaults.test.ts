import { structuredLaunchModelSeedOptions } from '../../../../../../../shared/native-chat/input/session-options/native-chat-session-option-defaults'
import { resolveAgentSessionOptionLaunch } from '../../../../../../../shared/agent-session/options/launch/agent-session-option-launch'
import { describe, expect, it } from 'vitest'
import {
  createOrcaSessionId,
  formatOrcaSessionAddress
} from '../../../../../../../shared/agent-session/identity/orca-session-address'
import { folderWorkspaceKey } from '../../../../../../../shared/workspace/identity/workspace-scope'
import type { OrchestrationSessionCaller } from '../../../../../orchestration/addressing/orchestration-caller-identity'
import { resolveWorkerLaunchPreferences } from './launch/worker-launch-preferences'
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
