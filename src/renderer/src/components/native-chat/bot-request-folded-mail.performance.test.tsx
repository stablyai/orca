// @vitest-environment happy-dom
// PR #57123: a folded-mail batch made every mounted bot transcript look up each mail ID in its
// loaded rows; a transcript now looks up only the mail folded since its last read.
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import { foldBotRequestMail, useBotRequestFoldedMail } from './bot-request-folded-mail'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const notice = (messageId: string): NativeChatMessage => ({
  id: `row-${messageId}`,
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
      messages: [{ messageId, runId: 'run_1', from: 'term_a', content: { subject: [0, 0] } }]
    }
  }
})

it('looks up no loaded mail ID beyond the folded ones when a batch folds', async () => {
  const loaded = Array.from({ length: 2_000 }, (_, index) => `loaded-${index}`)
  const rows = loaded.map(notice)
  const { result } = renderHook(() => useBotRequestFoldedMail(rows))
  const has = vi.spyOn(Set.prototype, 'has')
  const loadedLookups = (folded: string | null) =>
    has.mock.calls.filter(([id]) => loaded.includes(id) && id !== folded).length

  foldBotRequestMail(['another-chat'])
  await act(() => Promise.resolve())
  expect(loadedLookups(null)).toBe(0)

  has.mockClear()
  foldBotRequestMail(['loaded-1500'])
  await act(() => Promise.resolve())
  expect(loadedLookups('loaded-1500')).toBe(0)
  expect([...result.current]).toEqual(['loaded-1500'])
})
