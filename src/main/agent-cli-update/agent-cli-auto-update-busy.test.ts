import { it, expect, vi } from 'vitest'
import { StructuredAgentSessionLaunchContinuationOnce } from '../runtime/agent-session/lifecycle/structured-agent-session-launch-continuation'
import { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  setStructuredAgentSessionHost,
  structuredAgentIdle
} from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createRestTestRig,
  foundRestTestChat
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-rest-test-rig.test-fixture'
import { agentSessionRecordFixture } from '../native-chat/testing/agent-session-record-test-fixture'
import { agentSessionConversationView } from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'

vi.mock('../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: false
}))

it('defers during recovery and distinguishes starts and children from saved records', async () => {
  const rig = await createRestTestRig()
  try {
    setStructuredAgentSessionHost(null)
    expect(structuredAgentIdle('claude', false)).toBe(false)
    const launch = new StructuredAgentSessionLaunchContinuationOnce()
    launch.start(undefined)
    expect(structuredAgentIdle('claude', (await launch.continued).noHost === true)).toBe(true)
    setStructuredAgentSessionHost(rig.host)
    expect(structuredAgentIdle('claude', false)).toBe(false)
    await foundRestTestChat(rig)
    expect(structuredAgentIdle('codex', true)).toBe(false)
    const record = agentSessionRecordFixture({ sessionId: 'teams', provider: 'claude-agent-teams' })
    const get = rig.store.getConversation.bind(rig.store)
    vi.spyOn(rig.store, 'getConversation').mockImplementation((id) =>
      id === 'teams' ? agentSessionConversationView(record) : get(id)
    )
    expect(structuredAgentIdle('claude', true)).toBe(true)
    rig.host.collaboratorsForTests().runtimeState.startFlights.register('teams', {
      attemptId: 'start',
      abort: vi.fn(),
      outcome: new Promise(() => {})
    })
    expect(structuredAgentIdle('claude', true)).toBe(false)
    expect(structuredAgentIdle('opencode', true)).toBe(true)
  } finally {
    setStructuredAgentSessionHost(null)
    await rig.dispose()
  }
})
it('ignores plain shells but counts local team launches', async () => {
  const runtime = new OrcaRuntimeService()
  runtime.registerPty('shell', 'repo::/wt', null, {
    tabId: 'tab_shell',
    leafId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    incarnationId: 'inc-shell',
    terminalHandle: 'term_shell'
  })
  expect(runtime.hasLocalAgentPty('claude')).toBe(false)
  const shell = runtime.ptysVisibleTo('owner').get('shell')
  if (!shell) {
    throw new Error('missing shell')
  }
  shell.foregroundAgent = 'claude'
  expect(runtime.hasLocalAgentPty('claude')).toBe(true)
  shell.foregroundAgent = null
  runtime.registerPty('teams', 'repo::/wt', null, {
    tabId: 'tab_teams',
    leafId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    incarnationId: 'inc-teams',
    terminalHandle: 'term_teams',
    agentLaunchAuthority: { launchToken: 'tok-teams', launchAgent: 'claude-agent-teams' }
  })
  expect(runtime.hasLocalAgentPty('claude')).toBe(true)
  await runtime.onPtyExit('shell', 0)
  await runtime.onPtyExit('teams', 0)
})
