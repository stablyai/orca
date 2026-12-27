import { expect, it } from 'vitest'
import type { ClaudeStreamJsonLaunch } from '../claude-stream-json-connection'
import { claudeChatConnectionOpener } from './claude-kept-agent-connection'

const LAUNCH: ClaudeStreamJsonLaunch = {
  pathToClaudeCodeExecutable: 'claude',
  options: {},
  cwd: '/'
}
/** Stands for a new agent's spawn. */
const SPAWNED = new Error('the agent would spawn here')

function opener(freshSpawnRefusal?: Error) {
  return claudeChatConnectionOpener(
    'session-1',
    async () => {
      throw SPAWNED
    },
    freshSpawnRefusal ? { freshSpawnRefusal } : {}
  )
}

it('answers a launch only a kept agent may run with its refusal when no agent was kept', async () => {
  const refusal = new Error('history is in another account')
  // No relay is installed here, so there is no kept agent to reattach.
  await expect(opener(refusal)(LAUNCH, {})).rejects.toBe(refusal)
  await expect(opener()(LAUNCH, {})).rejects.toBe(SPAWNED)
})
