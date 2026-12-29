import { COPILOT_LAUNCH_SPEC } from '../../../copilot/copilot-acp-launch-spec'
import { AcpStructuredOptions } from '../../../acp/options/acp-structured-options'
import type { AcpStructuredSession } from '../../../acp/session/acp-structured-session-contract'
import { prepareAcpMessageOptions } from '../../../acp/turns/acp-message-execution-options'
import { launchSyncHarness } from '../options/structured-agent-session-launch-options.test-fixture'
import { describe, expect, it, onTestFinished } from 'vitest'
import { setAgentFullAccessPolicy } from '#shared/agent-launch/permissions/agent-full-access-policy'
import { structuredAgentSessionImmediatePermission } from '../options/structured-agent-session-launch-permission'
import { structuredAgentSessionOptionOverridesRefusal } from '../options/structured-agent-session-option-intent'
import { createConfiguredPermissionMode } from '../../../bots/chats/bot-provider-switch-sync'
import { agentSessionRecordFixture } from '../../testing/agent-session-record-test-fixture'
import { queuedPickPermissionMode } from './structured-agent-session-provider-handoff'

const leaving = (provider: string, permissionMode?: string) =>
  agentSessionRecordFixture({ sessionId: 'session-1', provider, permissionMode })

it.each([
  ['pi', 'ask', undefined, 'ask'],
  ['aug', 'full-access', undefined, 'full-access'],
  ['pi', 'ask', 'full-access', 'ask'],
  ['pi', 'full-access', 'ask', 'ask']
])(
  'moves a chat off %s onto its configured %s, which a pick of %s may narrow but never widen',
  (provider, configured, picked, committed) => {
    expect(
      queuedPickPermissionMode('codex', picked, leaving(provider), () => ({
        mode: configured,
        agentOverride: false
      }))
    ).toBe(committed)
  }
)

it.each([
  ['full-access', 'own', undefined, 'own'],
  ['full-access', 'own', 'full-access', 'own'],
  ['own', 'own', 'full-access', 'own'],
  ['auto', 'own', undefined, 'auto'],
  ['ask', 'own', undefined, 'ask'],
  ['accept-edits', 'own', undefined, 'ask'],
  ['full-access', 'auto', undefined, 'auto'],
  ['ask', 'full-access', undefined, 'ask'],
  ['full-access', 'ask', 'full-access', 'ask'],
  ['full-access', 'own', 'auto', 'auto'],
  ['own', 'ask', undefined, 'ask'],
  ['own', 'full-access', undefined, 'full-access']
])(
  'caps %s at the target override %s, including an explicit pick of %s',
  (mode, cap, picked, expected) => {
    expect(
      queuedPickPermissionMode('codex', picked, leaving('claude', mode), () => ({
        mode: cap,
        agentOverride: true
      }))
    ).toBe(expected)
  }
)

it('keeps a saved full access through an agent switch while a team blocks it, and runs it as Ask', () => {
  setAgentFullAccessPolicy(() => true)
  onTestFinished(() => setAgentFullAccessPolicy(() => false))
  const configured = createConfiguredPermissionMode({
    botOfRecord: () => null,
    getSettings: () => ({
      agentPermissionDefault: 'ask',
      agentPermissionOverrides: { codex: 'full-access' }
    })
  })
  const current = leaving('claude', 'full-access')
  expect(queuedPickPermissionMode('codex', undefined, current, configured)).toBe('full-access')
  expect(queuedPickPermissionMode('codex', undefined, current)).toBe('full-access')

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only presence is read.
  const agents = { definition: () => ({}) } as unknown as Parameters<
    typeof structuredAgentSessionImmediatePermission
  >[0]['agents']
  expect(structuredAgentSessionImmediatePermission({ agents }, current)).toBe('ask')
  expect(
    structuredAgentSessionOptionOverridesRefusal(agents, 'claude', {
      permissionMode: 'full-access'
    })
  ).toBeNull()
})

describe('pending bot model changes at send', () => {
  const firstId = 'chat-1'
  const old = { model: 'old' }
  const saved = {
    origin: 'probe' as const,
    fetchedAt: 1,
    models: [{ id: 'new', label: 'Default new', isDefault: true, efforts: [] }]
  }

  it('drops a retired Copilot pin without announcing a switch or requesting it again', async () => {
    const chat = launchSyncHarness('copilot', { model: 'retired' }, () => saved)
    await chat.clear()
    expect.soft(await chat.flush()).toEqual([])
    expect(chat.records.get(firstId)!.pendingModelChange).toBeUndefined()
    const spec = COPILOT_LAUNCH_SPEC
    const options = new AcpStructuredOptions(spec.dialect)
    options.adoptSession({
      models: { currentModelId: 'new', availableModels: [{ modelId: 'new', name: 'New' }] }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: preparation needs only the live menu and dialect.
    const session = { spec, options } as AcpStructuredSession
    const prepared = await prepareAcpMessageOptions(
      session,
      chat.records.get(firstId)!.options,
      async (key, value) => {
        if (value === 'retired') {
          throw new Error('model unavailable')
        }
        options.adoptOwnWrite(key, value)
      },
      () => true
    )
    expect(prepared).toEqual({ applied: true, confirmedModel: 'new' })
  })

  it('clears an unsent Kiro pick and applies the new effort without a switch notice', async () => {
    const chat = launchSyncHarness('kiro', old, () => saved)
    chat.load()
    await chat.clear({ model: 'low-only' }, ['model'])
    await chat.clear({ effort: 'high' }, ['model', 'effort'])
    expect.soft(chat.records.get(firstId)!.options).toEqual({ effort: 'high' })
    expect(await chat.flush()).toEqual([])
  })

  it('announces only the final pick from the running model after a clear', async () => {
    const chat = launchSyncHarness('kiro', old, () => saved)
    await chat.clear()
    expect.soft(chat.records.get(firstId)!.options?.model).toBeUndefined()
    await chat.clear({ model: 'new' })
    expect(await chat.flush()).toMatchObject([
      { harnessSwitch: { fromModel: 'old', toModel: 'new' } }
    ])
  })
})
