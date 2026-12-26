import { expect, it } from 'vitest'
import { collectWslMoveGateInputs } from './wsl-move-gate-facts'
import { assessWslMoveTerminals, type WslMoveChatFacts } from './wsl-move-terminal-gate'

const CHAT = 'structworker_1'
const TERMINAL = 'term_1'

async function blockers(
  state: string,
  agentHandle: string | null,
  chats: readonly WslMoveChatFacts[] = []
): Promise<string[]> {
  const gate = assessWslMoveTerminals(
    await collectWslMoveGateInputs(
      {
        listTerminals: () => [],
        inspect: async () => {
          throw new Error('no terminal to inspect')
        },
        agentRows: () => [],
        scrollbackBytes: async () => 0,
        chats: async () => chats,
        automationRuns: () => [],
        dispatches: () => [{ dispatchId: 'd1', worktreeId: 'wt-moving', state, agentHandle }]
      },
      { workspaceIds: ['wt-moving'], workspaceKeys: new Set(['wt-moving']) }
    )
  )
  return gate.verdict === 'blocked' ? gate.blockers.map(({ kind }) => kind) : []
}

it.each([
  ['starting', CHAT, ['dispatch-running']],
  ['ready', CHAT, ['dispatch-running']],
  ['start_unknown', CHAT, []],
  ['stopping', CHAT, []],
  ['stop_unknown', CHAT, []],
  ['start_unknown', TERMINAL, ['dispatch-running']],
  ['stopping', TERMINAL, ['dispatch-running']],
  ['stop_unknown', TERMINAL, ['dispatch-running']],
  ['stop_unknown', null, ['dispatch-running']]
])('a %s worker on %s blocks the move with %j', async (state, agentHandle, expected) => {
  await expect(blockers(state, agentHandle)).resolves.toEqual(expected)
})

it.each([
  ['working', 'agent-working'],
  ['unverifiable', 'unverifiable']
] as const)('a lost worker whose chat is %s still blocks', async (state, kind) => {
  const chat = { sessionId: 's1', workspaceId: 'wt-moving', title: null, state }
  await expect(blockers('start_unknown', CHAT, [chat])).resolves.toEqual([kind])
})
