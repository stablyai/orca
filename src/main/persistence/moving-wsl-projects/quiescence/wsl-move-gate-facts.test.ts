import { expect, it } from 'vitest'
import { collectWslMoveGateInputs, type WslMoveDispatchRow } from './wsl-move-gate-facts'
import { assessWslMoveTerminals, type WslMoveChatFacts } from './wsl-move-terminal-gate'

type ChatAgent = WslMoveDispatchRow['chatAgent']

async function blockers(
  state: string,
  chatAgent: ChatAgent,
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
        dispatches: async () => [{ dispatchId: 'd1', worktreeId: 'wt-moving', state, chatAgent }]
      },
      { workspaceIds: ['wt-moving'], workspaceKeys: new Set(['wt-moving']) }
    )
  )
  return gate.verdict === 'blocked' ? gate.blockers.map(({ kind }) => kind) : []
}

it.each<[string, ChatAgent, string[]]>([
  ['starting', 'stopped', ['dispatch-running']],
  ['ready', 'running', ['dispatch-running']],
  ['ready', 'stopped', []],
  ['start_unknown', 'running', []],
  ['stopping', 'running', []],
  ['stop_unknown', 'running', []],
  ['ready', null, ['dispatch-running']],
  ['start_unknown', null, ['dispatch-running']],
  ['stopping', null, ['dispatch-running']],
  ['stop_unknown', null, ['dispatch-running']]
])('a %s worker with chat agent %s blocks the move with %j', async (state, agent, expected) => {
  await expect(blockers(state, agent)).resolves.toEqual(expected)
})

it.each([
  ['working', 'agent-working'],
  ['unverifiable', 'unverifiable']
] as const)('a lost worker whose chat is %s still blocks', async (state, kind) => {
  const chat = { sessionId: 's1', workspaceId: 'wt-moving', title: null, state }
  await expect(blockers('ready', 'stopped', [chat])).resolves.toEqual([kind])
})
