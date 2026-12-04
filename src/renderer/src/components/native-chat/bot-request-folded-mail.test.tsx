// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import { foldBotRequestMail, useBotRequestFoldedMail } from './bot-request-folded-mail'

afterEach(cleanup)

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
const sorted = (set: ReadonlySet<string>) => [...set].sort()

it('selects exactly its rows folded mail across mounts, row changes and later batches', async () => {
  foldBotRequestMail(['a-1'])
  let rows = [notice('n1', ['a-1', 'a-2']), notice('n2', ['a-3'])]
  const first = renderHook(() => useBotRequestFoldedMail(rows))
  expect(sorted(first.result.current)).toEqual(['a-1'])

  // Another chat's mail, or mail folded again, keeps the same set.
  const settled = first.result.current
  foldBotRequestMail(['elsewhere', 'a-1'])
  await flush()
  expect(first.result.current).toBe(settled)

  foldBotRequestMail(['a-2'])
  await flush()
  expect(sorted(first.result.current)).toEqual(['a-1', 'a-2'])

  // Rows that change between batches pick up mail folded before the change and after it.
  foldBotRequestMail(['a-4'])
  await flush()
  rows = [notice('n2', ['a-3']), notice('n3', ['a-4', 'a-5'])]
  first.rerender()
  expect(sorted(first.result.current)).toEqual(['a-4'])
  foldBotRequestMail(['a-5', 'a-3'])
  await flush()
  expect(sorted(first.result.current)).toEqual(['a-3', 'a-4', 'a-5'])

  // A transcript mounted later, or mounted again, starts from everything already folded.
  first.unmount()
  const again = renderHook(() => useBotRequestFoldedMail(rows))
  expect(sorted(again.result.current)).toEqual(['a-3', 'a-4', 'a-5'])
})
