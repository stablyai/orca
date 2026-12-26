import { expect, it } from 'vitest'
import { collectWslMoveGateInputs } from './wsl-move-gate-facts'

const CHAT = 'structworker_1'
const TERMINAL = 'term_1'

it.each([
  ['starting', CHAT, ['d1']],
  ['ready', CHAT, ['d1']],
  ['start_unknown', CHAT, []],
  ['stopping', CHAT, []],
  ['stop_unknown', CHAT, []],
  ['start_unknown', TERMINAL, ['d1']],
  ['stopping', TERMINAL, ['d1']],
  ['stop_unknown', TERMINAL, ['d1']],
  ['stop_unknown', null, ['d1']]
])('a %s worker on %s holds the move through %j', async (state, agentHandle, expected) => {
  const inputs = await collectWslMoveGateInputs(
    {
      listTerminals: () => [],
      inspect: async () => {
        throw new Error('no terminal to inspect')
      },
      agentRows: () => [],
      scrollbackBytes: async () => 0,
      chats: async () => [],
      automationRuns: () => [],
      dispatches: () => [{ dispatchId: 'd1', worktreeId: 'wt-moving', state, agentHandle }]
    },
    { workspaceIds: ['wt-moving'], workspaceKeys: new Set(['wt-moving']) }
  )
  expect(inputs.activeDispatchIds).toEqual(expected)
})
