// @vitest-environment happy-dom
// The production paths a reply's strip leads into: the transcript answering a live reply's jump, and
// a terminal message shown as not sent coming back for Edit with its quote but no jump.
import { act, cleanup, renderHook } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { requestNativeChatMessageReveal } from './native-chat-reply-context'
import { withNativeChatReplyContext } from './native-chat-reply-quote'
import {
  readNativeChatReplyTarget,
  resetNativeChatReplyTargetsForTests
} from './native-chat-reply-target'
import { useNativeChatMessageReveal } from '../../viewport/navigation/use-native-chat-message-reveal'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import { useNativeChatPendingDelivery } from '../../session/terminal/delivery/use-native-chat-pending-delivery'
import { readNativeChatComposerDraft } from '../../drafts/native-chat-composer-draft-store'
import { clearNativeChatComposerDraftsForTests } from '../../drafts/native-chat-draft-reset'

beforeEach(() => {
  localStorage.clear()
  resetNativeChatReplyTargetsForTests()
  clearNativeChatComposerDraftsForTests()
})
afterEach(() => {
  cleanup()
  document.body.innerHTML = ''
})

const slot = (id: string): NativeChatTranscriptSlot =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reveal reads only a slot's kind and its message id.
  ({
    kind: 'message',
    message: { id, role: 'assistant', blocks: [] }
  }) as unknown as NativeChatTranscriptSlot

it('the transcript jumps to a live reply’s loaded message, and answers nothing for one gone or rebuilt from text', () => {
  const root = document.createElement('div')
  root.setAttribute('data-native-chat-root', 'true')
  const scroller = document.createElement('div')
  const from = document.createElement('div')
  root.append(scroller, from)
  document.body.append(root)
  const jumpToMessage = vi.fn()
  const view = renderHook(
    ({ slots }: { slots: readonly NativeChatTranscriptSlot[] }) => {
      const scrollRef = useRef<HTMLDivElement | null>(scroller)
      useNativeChatMessageReveal({ slots, scrollRef, subagentId: null, jumpToMessage })
    },
    { initialProps: { slots: [slot('m-1'), slot('m-2')] } }
  )
  // A probe only asks; it never moves the transcript.
  expect(requestNativeChatMessageReveal(from, { messageId: 'm-2' }, { probe: true })).toBe(true)
  expect(jumpToMessage).not.toHaveBeenCalled()
  // Activating the strip's jump moves to that message.
  expect(requestNativeChatMessageReveal(from, { messageId: 'm-2' }, { probe: false })).toBe(true)
  expect(jumpToMessage).toHaveBeenCalledWith('m-2')
  // Gone from the transcript, or a quote rebuilt from sent text: nothing to jump to.
  view.rerender({ slots: [slot('m-1')] })
  expect(requestNativeChatMessageReveal(from, { messageId: 'm-2' }, { probe: false })).toBe(false)
  expect(requestNativeChatMessageReveal(from, { messageId: '' }, { probe: false })).toBe(false)
  expect(jumpToMessage).toHaveBeenCalledTimes(1)
})

it('a terminal reply shown as not sent comes back for Edit as its words with a quote that names no message', () => {
  const words = 'Why is it blue?'
  const sent = withNativeChatReplyContext(
    words,
    { author: 'agent', excerpt: 'Updated the three cards.' },
    'Codex'
  )
  const { result } = renderHook(() =>
    useNativeChatPendingDelivery({
      paneKey: 'pane:terminal',
      agent: 'codex',
      session: { messages: [] }
    })
  )
  let id = ''
  act(() => {
    id = result.current.record(sent)
  })
  act(() => result.current.reject(id))
  const notice = result.current.notices.get(`pending:${id}`)
  expect(notice?.text).toBe('Message not sent')
  act(() => notice?.onEdit?.())
  expect(readNativeChatComposerDraft('pane:terminal').text).toBe(words)
  expect(readNativeChatReplyTarget('pane:terminal')).toMatchObject({
    messageId: '',
    author: 'agent',
    agentLabel: 'Codex',
    excerpt: 'Updated the three cards.'
  })
})
