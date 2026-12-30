import { expect, it, onTestFinished } from 'vitest'
import { setAgentFullAccessPolicy } from '#shared/agent-launch/permissions/agent-full-access-policy'
import { structuredAgentSessionImmediatePermission } from '../options/structured-agent-session-launch-permission'
import { structuredAgentSessionOptionOverridesRefusal } from '../options/structured-agent-session-option-intent'
import { createConfiguredPermissionMode } from '../../../bots/chats/bot-provider-switch-sync'
import { agentSessionRecordFixture } from '../../testing/agent-session-record-test-fixture'
import { buildCustomAcpLaunchSpec } from '../../../acp/launch/custom-acp-launch-spec'
import { acpStructuredAgentDefinition } from '../../../acp/session/acp-structured-agent-definitions'
import { PI_RPC_AGENT } from '../../../pi/rpc-agent-definition'
import { structuredAgentsDeclaringNothing } from '../providers/testing/structured-agent-session-adapter-router.test-fixture'
import { queuedPickPermissionMode } from './structured-agent-session-provider-handoff'
import { refuseUnsupportedTargetPick } from './structured-agent-session-target-selection'

const leaving = (provider: string, permissionMode?: string) =>
  agentSessionRecordFixture({ sessionId: 'session-1', provider, permissionMode })

it('keeps Ask through a custom ACP pick even before a mode has been saved', () => {
  const custom = acpStructuredAgentDefinition(
    buildCustomAcpLaunchSpec({ id: 'finch', name: 'Finch', command: 'finch', args: [] })
  )
  const agents = structuredAgentsDeclaringNothing([custom, PI_RPC_AGENT])
  const deps = { agents, adapter: agents.registration('finch')!.adapter }

  expect(refuseUnsupportedTargetPick(deps, leaving('claude', 'ask'), 'finch')).toBeNull()
  expect(refuseUnsupportedTargetPick(deps, leaving('finch'), 'pi')).toMatchObject({
    details: { reason: 'pickDropsApprovals' }
  })
})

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
