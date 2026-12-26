import { beforeEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import type { AgentStatusObservationOrigin } from '../../../../../../shared/agent-status/contracts/agent-status-observation'
import type { AgentStatusPayload } from '../contracts/agent-status-contract'

const paneKey = 'tab-a:22222222-2222-4222-8222-222222222222'
let revision = 0

function write(origin: AgentStatusObservationOrigin, payload: Partial<AgentStatusPayload> = {}) {
  revision += 1
  useAppStore.getState().setAgentStatus(
    paneKey,
    {
      state: 'working',
      prompt: '',
      agentType: 'claude',
      observation: {
        origin,
        authorityId: 'test',
        incarnation: 0,
        revision,
        observedAt: 1000 + revision,
        kind: 'snapshot'
      },
      ...payload
    },
    undefined,
    { updatedAt: 1000 + revision },
    { tabId: 'tab-a', worktreeId: 'wt-a' }
  )
  return useAppStore.getState().agentStatusByPaneKey.get(paneKey)
}

const done = { state: 'done' as const, stateStartedAt: 1000 }

beforeEach(() => {
  useAppStore.setState({
    tabsByWorktree: { 'wt-a': [makeTab({ id: 'tab-a', worktreeId: 'wt-a' })] }
  })
  useAppStore.getState().dropAgentStatus(paneKey)
  const held = write('hook', { prompt: 'watch', mainAgent: done, passiveWaitReason: 'ci' })
  expect(held?.passiveWaitReason).toBe('ci')
})

it.each(['osc', 'title'] as const)('keeps the wait reason through a blind %s repaint', (origin) => {
  expect(write(origin)).toMatchObject({ passiveWaitReason: 'ci', mainAgent: { state: 'done' } })
})

it.each<[string, AgentStatusObservationOrigin, Partial<AgentStatusPayload>]>([
  ['a hook that omits it', 'hook', { mainAgent: done }],
  ['a host row that already dropped it', 'osc', { mainAgent: done }],
  ['a new prompt', 'osc', { prompt: 'next' }],
  ['a question', 'osc', { state: 'waiting' }],
  ['the end of the work', 'osc', { state: 'done' }],
  ['a new run', 'process', {}],
  ['a launch', 'launch', {}]
])('drops the wait reason on %s', (_change, origin, payload) => {
  expect(write(origin, payload)?.passiveWaitReason).toBeUndefined()
  expect(write('osc')?.passiveWaitReason).toBeUndefined()
})
