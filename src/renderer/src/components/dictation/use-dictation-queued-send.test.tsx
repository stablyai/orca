// @vitest-environment happy-dom

import type { RefObject } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { registerDictationComposerTarget } from './dictation-composer-registry'
import type { DictationSession } from './dictation-session-machine'
import {
  createDictationKeptRecording,
  type DictationKeptRecording
} from './dictation-kept-recording'
import { createDictationTranscriptDelivery } from './dictation-transcript-delivery'
import { useDictationQueuedSend, useSendAfterDictation } from './use-dictation-queued-send'

afterEach(cleanup)

it('sends the queued message to the chat where Enter was pressed after the composer is reused by another chat', async () => {
  let draft = ''
  let draftB = ''
  const sentToA = vi.fn<(text: string) => void>()
  const sentToB = vi.fn<(text: string) => void>()
  const root = { current: document.createElement('div') }
  const sessionRef: RefObject<DictationSession> = {
    current: { phase: 'listening', run: 1, sessionId: 'session', heardFinalText: false }
  }
  const keptRef: RefObject<DictationKeptRecording | null> = { current: null }
  let release = async (_run: number, _confirmed: boolean): Promise<void> => {}
  let send = (): void => {}

  function Controller(): null {
    release = useDictationQueuedSend(sessionRef, keptRef).release
    return null
  }
  function Composer({
    scopeKey,
    sendMessage
  }: {
    scopeKey: string
    sendMessage: (intent?: string) => void
  }): null {
    send = useSendAfterDictation(root, sendMessage, scopeKey)
    return null
  }

  // The real submission closures read their chat's draft store when called, not when rendered.
  const sendMessageA = (): void => sentToA(draft)
  const sendMessageB = (): void => sentToB(draftB)
  const app = (scopeKey: string, sendMessage: (intent?: string) => void): React.JSX.Element => (
    <>
      <Controller />
      <Composer scopeKey={scopeKey} sendMessage={sendMessage} />
    </>
  )

  const unregister = registerDictationComposerTarget(
    root.current,
    (text) => {
      draft = text
      return true
    },
    'chat-a'
  )
  try {
    const { rerender } = render(app('chat-a', sendMessageA))
    const deliver = createDictationTranscriptDelivery()
    keptRef.current = createDictationKeptRecording(null, deliver, {})
    act(() => send())
    expect(sentToA).not.toHaveBeenCalled()
    expect(sentToB).not.toHaveBeenCalled()

    // Switching chats reuses the composer with the other chat's scope and send closure.
    rerender(app('chat-b', sendMessageB))

    deliver('Reply only with the word mango.', keptRef.current.target)
    await act(() => release(1, true))

    expect(sentToA.mock.calls).toEqual([['Reply only with the word mango.']])
    expect(sentToB).not.toHaveBeenCalled()
  } finally {
    unregister()
  }
})
