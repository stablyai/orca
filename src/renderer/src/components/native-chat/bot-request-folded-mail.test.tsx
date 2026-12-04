// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import { foldBotRequestMail, useBotRequestFoldedMail } from './bot-request-folded-mail'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

/** A "Message from" notice pointing at these mail IDs. */
const notice = (id: string, mailIds: readonly string[]): NativeChatMessage => ({
  id,
  role: 'user',
  source: 'transcript',
  timestamp: 1,
  blocks: [{ type: 'text', text: 'Mail.' }],
  from: {
    kind: 'agent',
    senders: [],
    orchestration: {
      message: 'mail-notice',
      mailbox: 'term_b',
      dispatchId: null,
      messages: mailIds.map((messageId) => ({
        messageId,
        runId: 'run_1',
        from: 'term_a',
        content: { subject: [0, 0] }
      }))
    }
  }
})

const flush = () => act(() => Promise.resolve())

it('picks up mail folded before and after mount, and keeps its set while other mail folds', async () => {
  foldBotRequestMail(['a-early'])
  const rows = [notice('n1', ['a-early', 'a-late']), notice('n2', ['a-open'])]
  const { result } = renderHook(() => useBotRequestFoldedMail(rows))
  expect([...result.current]).toEqual(['a-early'])

  const before = result.current
  foldBotRequestMail(['elsewhere'])
  await flush()
  expect(result.current).toBe(before)

  foldBotRequestMail(['a-late', 'a-early'])
  await flush()
  expect([...result.current].sort()).toEqual(['a-early', 'a-late'])
})

it('checks only the newly folded mail, not every loaded mail ID, when another chat folds', async () => {
  const loaded = Array.from({ length: 2_000 }, (_, index) => `b-${index}`)
  const rows = loaded.map((id) => notice(`row-${id}`, [id]))
  const { result } = renderHook(() => useBotRequestFoldedMail(rows))
  const before = result.current

  const has = vi.spyOn(Set.prototype, 'has')
  foldBotRequestMail(['other-chat'])
  await flush()
  const lookups = has.mock.calls.length
  has.mockRestore()

  expect(result.current).toBe(before)
  // Walking the 2,000 loaded IDs would take at least 2,000 lookups.
  expect(lookups).toBeLessThan(100)
})
