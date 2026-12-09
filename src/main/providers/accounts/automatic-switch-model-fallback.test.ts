import { expect, it } from 'vitest'
import type { ChatModelFallback } from '../../../shared/agent-session/options/model-fallback/chat-model-fallback'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'
import type { AutomaticAccountSwitchCut } from './automatic-switch-adapter'
import { planModelFallback } from './automatic-switch-model-fallback'

const home = { variable: 'CLAUDE_CONFIG_DIR', path: '/accounts/a' } as const
const earlier: ChatModelFallback = { from: 'fable', to: 'opus', turnItemId: 'turn-0', at: 1 }
const chat = (id: string, modelFallback?: ChatModelFallback): AutomaticAccountSwitchCut => ({
  id,
  record: agentSessionRecordFixture({
    sessionId: id,
    options: { model: 'fable' },
    ...(modelFallback ? { modelFallback } : {})
  }),
  cut: { chain: 0, turnItemId: `turn-${id}`, turnEndedAt: 5, resetsAt: 50 },
  home
})

it('takes back only the fallbacks it saved when the account does not move', async () => {
  const writes: string[] = []
  const plan = planModelFallback(
    'claude',
    [chat('new'), chat('held', earlier)],
    {
      of: () => 'opus',
      mark: async (cut, _fallback, end) => {
        writes.push(`${end ? 'end' : 'save'}:${cut.id}`)
        return true
      },
      holds: () => true
    },
    () => true,
    9
  )

  expect(plan.offered).toBe(true)
  expect(await plan.commit({ modelFallback: true }, async () => undefined)).toBeUndefined()
  expect(writes).toEqual(['save:new', 'end:new'])
})

it('moves no account for a chat whose earlier fallback has been taken back since its cut', async () => {
  const selected: string[] = []
  const plan = planModelFallback(
    'claude',
    [chat('held', earlier)],
    { of: () => 'opus', mark: async () => true, holds: () => false },
    () => true,
    9
  )

  const moved = await plan.commit({ modelFallback: true }, async () => {
    selected.push('account-b')
    return {}
  })

  expect(moved).toBeUndefined()
  expect(selected).toEqual([])
})

it('offers no fallback while a terminal on the metered model is stopped with the chats', () => {
  const terminal: AutomaticAccountSwitchCut = {
    id: 'pane',
    subject: { kind: 'terminal', paneKey: 'tab:leaf', ptyId: 'pty', model: 'fable', resumes: true },
    cut: { chain: 0, turnItemId: 'turn-pane', turnEndedAt: 5, resetsAt: 50 },
    home
  }
  const deps = { of: () => 'opus', mark: async () => true, holds: () => true }

  expect(planModelFallback('claude', [chat('a'), terminal], deps, () => true, 9).offered).toBe(
    false
  )
})
