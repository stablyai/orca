import { expect, it } from 'vitest'
import {
  FIRST_PROMPT_UUID,
  prompt,
  relaunchAliasedFirstTurn,
  reply,
  turnEnded
} from './claude-first-turn-recovery.test-fixture'

it('completes the original first turn when runningTurn.userItemId is the aliased provider key', async () => {
  const relaunched = await relaunchAliasedFirstTurn(
    [
      prompt(FIRST_PROMPT_UUID, 3, 'Count to 5'),
      reply('a1', FIRST_PROMPT_UUID, 4, '1 2 3 4 5', 'end_turn')
    ],
    { omitTrailingNewline: true }
  )

  expect(relaunched.warnings).toEqual([])
  expect(relaunched.turns.map((turn) => turn.itemId)).toEqual([relaunched.turnItemId])
  expect(relaunched.state).toBe('completed')
  expect(relaunched.stopRows).toEqual([])
  expect(relaunched.offer).toBeNull()
  expect(relaunched.replies).toEqual(['1 2 3 4 5'])
  expect(relaunched.assistantItems.map((item) => item.turnScope)).toEqual([
    { kind: 'turn', turnItemId: relaunched.turnItemId }
  ])
})

it('rejects a replaced transcript root prompt even when runningTurn.userItemId is an aliased provider key', async () => {
  const relaunched = await relaunchAliasedFirstTurn([
    prompt('replaced-prompt-uuid', 3, 'Cleared outside Orca'),
    reply('a1', 'replaced-prompt-uuid', 4, 'unrelated reply', 'end_turn'),
    turnEnded('d1', 'a1', 5)
  ])

  expect(relaunched.warningErrors).toEqual(['first-prompt-mismatch'])
  expect(relaunched.state).toBe('interrupted')
  expect(relaunched.offer?.activity?.state).toBe('working')
  expect(relaunched.replies).toEqual([])
})
