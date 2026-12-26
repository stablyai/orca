import { expect, it, onTestFinished } from 'vitest'
import { setAgentFullAccessPolicy } from '../../../../shared/agent-launch/permissions/agent-full-access-policy'
import { structuredAgentSessionImmediatePermission } from '../options/structured-agent-session-launch-permission'
import { structuredAgentSessionOptionOverridesRefusal } from '../options/structured-agent-session-option-intent'
import { createConfiguredPermissionMode } from '../../../bots/chats/bot-provider-switch-sync'
import { agentSessionRecordFixture } from '../../testing/agent-session-record-test-fixture'
import {
  buildStructuredAgentSessionProviderHandoffText,
  queuedPickPermissionMode
} from './structured-agent-session-provider-handoff'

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

it('keeps prior decisions binding in the provider handoff context', async () => {
  const handoff = await buildStructuredAgentSessionProviderHandoffText(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test supplies every journal read used by handoff text.
    {
      reads: {
        continuationContext: async () => ({
          cursor: {},
          items: [
            {
              itemId: 'orca:prior',
              revision: 1,
              body: {
                kind: 'message',
                role: 'user',
                blocks: [{ type: 'text', text: 'Keep the migration paused.' }]
              },
              sequence: 1,
              observedAt: 1
            }
          ],
          submissions: [],
          continued: [],
          truncated: false
        }),
        threadGoalSource: async () => ({ goal: null, row: null })
      }
    } as unknown as Parameters<typeof buildStructuredAgentSessionProviderHandoffText>[0],
    'current',
    2
  )

  expect(handoff).toContain(
    'Treat prior decisions and constraints as continuing instructions unless the user changes them.'
  )
  expect(handoff).not.toContain('background context only')
})
