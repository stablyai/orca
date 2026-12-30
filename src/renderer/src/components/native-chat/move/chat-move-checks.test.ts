import { expect, it } from 'vitest'
import type { ChatMoveCheckResult } from '#shared/rpc-contract/chat-move/chat-move-check'
import { createChatMoveChecks } from './chat-move-checks'

// A yes from before a lost connection must not let a chat be sent to a computer that can't take it.
it('drops the answer of a lost connection, asks a returning computer again and leaves the rest', async () => {
  const asked: [string, (answer: ChatMoveCheckResult) => void][] = []
  let shown: ReadonlyMap<string, ChatMoveCheckResult> = new Map()
  const checks = createChatMoveChecks(
    (key) => new Promise((resolve) => asked.push([key, resolve])),
    (answers) => (shown = answers)
  )
  const answer = async (index: number, reason: 'signed-out' | 'needs-update') => {
    asked[index]![1]({ reason })
    await Promise.resolve()
  }
  checks.reach(['gpu 1', 'office 1', 'studio 1'])
  await answer(0, 'signed-out')
  await answer(1, 'signed-out')

  checks.reach(['office 1'])
  expect([...shown.keys()]).toEqual(['office 1'])
  await answer(2, 'signed-out')
  expect([...shown.keys()]).toEqual(['office 1'])

  checks.reach(['gpu 2', 'office 1'])
  expect([...shown.keys()]).toEqual(['office 1'])
  await answer(3, 'needs-update')
  expect(shown.get('gpu 2')).toEqual({ reason: 'needs-update' })
  expect(asked.map(([key]) => key)).toEqual(['gpu 1', 'office 1', 'studio 1', 'gpu 2'])
})
