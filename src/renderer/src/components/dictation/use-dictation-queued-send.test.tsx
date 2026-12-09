// @vitest-environment happy-dom

import { Activity, useSyncExternalStore, type RefObject } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { DictationSession } from './dictation-session-machine'
import {
  createDictationKeptRecording,
  type DictationKeptRecording
} from './dictation-kept-recording'
import { createDictationTranscriptDelivery } from './dictation-transcript-delivery'
import { useDictationQueuedSend, useSendAfterDictation } from './use-dictation-queued-send'

afterEach(cleanup)

function setupQueuedSend() {
  let draft = ''
  const listeners = new Set<() => void>()
  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  const sent = vi.fn<(text: string) => void>()
  const root = { current: document.createElement('div') }
  root.current.dataset.nativeChatComposerScope = 'session-a'
  const sessionRef: RefObject<DictationSession> = {
    current: { phase: 'listening', run: 1, sessionId: 'session', heardFinalText: false }
  }
  const keptRef: RefObject<DictationKeptRecording | null> = { current: null }
  let release = async (_run: number): Promise<void> => {}
  let send = (): void => {}

  function Controller(): null {
    release = useDictationQueuedSend(sessionRef, keptRef).release
    return null
  }
  function Composer(): null {
    const text = useSyncExternalStore(subscribe, () => draft)
    send = useSendAfterDictation(root, () => sent(text))
    return null
  }
  const app = (visible: boolean): React.JSX.Element => (
    <>
      <Controller />
      <Activity mode={visible ? 'visible' : 'hidden'}>
        <Composer />
      </Activity>
    </>
  )
  const view = render(app(true))
  const target = {
    kind: 'composer' as const,
    root: root.current,
    draftScope: 'session-a',
    insert: (text: string) => {
      draft = text
      listeners.forEach((listener) => listener())
      return true
    }
  }
  const deliver = createDictationTranscriptDelivery()
  keptRef.current = createDictationKeptRecording(target, deliver, {})
  return {
    ...view,
    app,
    send: (): void => send(),
    release: (run: number): Promise<void> => release(run),
    deliver,
    target,
    sent,
    draft: (): string => draft
  }
}

it('does not queue a send after the same root switches to another draft scope', () => {
  const { send, target, sent } = setupQueuedSend()
  target.root.dataset.nativeChatComposerScope = 'session-b'
  act(() => send())
  expect(sent.mock.calls).toEqual([['']])
})

it('sends once the words land even when the chat was hidden after Enter', async () => {
  const { rerender, app, send, release, deliver, target, sent } = setupQueuedSend()
  act(() => send())
  expect(sent).not.toHaveBeenCalled()

  rerender(app(false))
  deliver('Reply only with the word mango.', target)
  await act(() => release(1))
  expect(sent.mock.calls).toEqual([['Reply only with the word mango.']])

  rerender(app(true))
  await act(async () => {})
  expect(sent).toHaveBeenCalledTimes(1)
})

it('drops the queued send when the dictation lands no text', async () => {
  const { send, release, sent, draft } = setupQueuedSend()
  act(() => send())
  // The engine returned nothing: settled() has nothing missed, but no words landed either.
  await act(() => release(1))
  expect(sent).not.toHaveBeenCalled()
  expect(draft()).toBe('')
})

it('drops the queued send when the dictation lands only whitespace', async () => {
  const { send, release, deliver, target, sent } = setupQueuedSend()
  act(() => send())
  deliver('   ', target)
  await act(() => release(1))
  expect(sent).not.toHaveBeenCalled()
})
