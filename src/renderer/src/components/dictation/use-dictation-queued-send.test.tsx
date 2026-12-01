// @vitest-environment happy-dom

import { Activity, useSyncExternalStore, type RefObject } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import {
  getDefaultSettings,
  getDefaultVoiceSettings
} from '../../../../shared/orca-profiles/constants'
import type { DictationSession } from './dictation-session-machine'
import {
  createDictationKeptRecording,
  type DictationKeptRecording
} from './dictation-kept-recording'
import { createDictationTranscriptDelivery } from './dictation-transcript-delivery'
import { useDictationQueuedSend, useSendAfterDictation } from './use-dictation-queued-send'
import { watchRecordingForTakeover } from './dictation-composer-takeover'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('sends once the words land even when the chat was hidden after Enter', async () => {
  let draft = ''
  const listeners = new Set<() => void>()
  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  const sent = vi.fn<(text: string) => void>()
  const root = { current: document.createElement('div') }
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
    send = useSendAfterDictation(root, () => sent(text), null)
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

  const { rerender } = render(app(true))
  const target = {
    kind: 'composer' as const,
    root: root.current,
    insert: (text: string) => {
      draft = text
      listeners.forEach((listener) => listener())
      return true
    }
  }
  const deliver = createDictationTranscriptDelivery()
  keptRef.current = createDictationKeptRecording(target, deliver, {})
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

function Chat(props: {
  autoSendTo: string | null
  onSend: () => void
  sessionRef: RefObject<DictationSession>
  keptRef: RefObject<DictationKeptRecording | null>
  ownerRef: { current: ReturnType<typeof useDictationQueuedSend> | null }
  rootRef: RefObject<HTMLDivElement | null>
}) {
  props.ownerRef.current = useDictationQueuedSend(props.sessionRef, props.keptRef)
  useSendAfterDictation(props.rootRef, props.onSend, props.autoSendTo)
  return (
    <div ref={props.rootRef}>
      <textarea />
    </div>
  )
}

/** A recording into the chat that sends to `autoSendTo`, still starting; `stop` ends it and starts its countdown. */
async function dictateInto(autoSendTo: string | null = 'session-a', autoSendAtStart = true) {
  vi.useFakeTimers()
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  useAppStore.setState({
    settings: {
      ...getDefaultSettings('/home/test'),
      voice: {
        ...getDefaultVoiceSettings(),
        enabled: true,
        autoSendAfterDictation: true,
        autoSendDelayMs: 1000
      }
    }
  })
  const sessionRef: RefObject<DictationSession> = {
    current: { phase: 'starting', run: 1, sessionId: '1', heardFinalText: true }
  }
  const keptRef: RefObject<DictationKeptRecording | null> = { current: null }
  const ownerRef: { current: ReturnType<typeof useDictationQueuedSend> | null } = { current: null }
  const rootRef: RefObject<HTMLDivElement | null> = { current: null }
  const props = { onSend: vi.fn(), sessionRef, keptRef, ownerRef, rootRef }
  const view = render(<Chat autoSendTo={autoSendTo} {...props} />)
  const root = rootRef.current!
  keptRef.current = {
    chunks: [],
    complete: true,
    cutOff: false,
    context: {},
    target: { kind: 'composer', root, insert: () => true },
    deliver: Object.assign(() => {}, {
      landedText: () => '',
      settled: async () => true,
      held: () => null,
      releaseHeld: () => {},
      hold: () => {}
    })
  }
  root.querySelector('textarea')!.focus()
  const owner = () => ownerRef.current!
  // As the controller does once the recording exists, before its engine is up.
  watchRecordingForTakeover(keptRef.current, autoSendAtStart)
  return {
    onSend: props.onSend,
    owner,
    root,
    switchTo: (autoSendTo: string) => view.rerender(<Chat autoSendTo={autoSendTo} {...props} />),
    stop: async () => {
      sessionRef.current = { ...sessionRef.current, phase: 'stopping' }
      owner().follow(sessionRef.current)
      void owner().release(1)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
    },
    waitPastDeadline: () =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(2000)
      })
  }
}

it('never sends a recording to a chat that replaced its own before dictation stopped', async () => {
  const chat = await dictateInto()
  chat.switchTo('session-b')
  await chat.stop()
  expect(chat.owner().autoSend).toBeNull()
  await chat.waitPastDeadline()
  expect(chat.onSend).not.toHaveBeenCalled()
})

it('never sends a recording to a chat that replaced its own during the countdown', async () => {
  const chat = await dictateInto()
  await chat.stop()
  expect(chat.owner().autoSend).not.toBeNull()
  chat.switchTo('session-b')
  await chat.waitPastDeadline()
  expect(chat.owner().autoSend).toBeNull()
  expect(chat.onSend).not.toHaveBeenCalled()
})

it('never sends a recording to a chat that replaced its own in the commit that hands the send over', async () => {
  const chat = await dictateInto()
  await chat.stop()
  await act(async () => {
    // The deadline queues the send for the composer's next commit, which also brings session-b.
    await vi.advanceTimersByTimeAsync(1000)
    chat.switchTo('session-b')
  })
  await chat.waitPastDeadline()
  expect(chat.onSend).not.toHaveBeenCalled()
})

it("keeps a group room's dictation as a draft: a composer with nowhere to auto-send never counts down", async () => {
  // BotGroupChat's composer passes keepsDictationAsDraft, which registers it with no destination.
  const chat = await dictateInto(null)
  await chat.stop()
  expect(chat.owner().autoSend).toBeNull()
  await chat.waitPastDeadline()
  expect(chat.onSend).not.toHaveBeenCalled()
})

/** Dispatches the event as the user's own: happy-dom's events are never trusted. */
function userEvent<T extends Event>(target: EventTarget, event: T): void {
  Object.defineProperty(event, 'isTrusted', { value: true })
  target.dispatchEvent(event)
}

it('keeps the draft when the user typed into the composer while the dictation was still starting', async () => {
  const chat = await dictateInto()
  userEvent(chat.root.querySelector('textarea')!, new KeyboardEvent('keydown', { key: 'a' }))
  await chat.stop()
  expect(chat.owner().autoSend).toBeNull()
  await chat.waitPastDeadline()
  expect(chat.onSend).not.toHaveBeenCalled()
})

it("still counts down after a press on the dictation's own Stop while it was starting", async () => {
  const chat = await dictateInto()
  const stop = document.createElement('button')
  stop.setAttribute('data-dictation-control', '')
  chat.root.append(stop)
  userEvent(stop, new PointerEvent('pointerdown', { bubbles: true }))
  await chat.stop()
  expect(chat.owner().autoSend).not.toBeNull()
  await chat.waitPastDeadline()
  expect(chat.onSend).toHaveBeenCalledTimes(1)
})

it('keeps the draft when the setting was turned on after the dictation started', async () => {
  const chat = await dictateInto('session-a', false)
  await chat.stop()
  expect(chat.owner().autoSend).toBeNull()
  await chat.waitPastDeadline()
  expect(chat.onSend).not.toHaveBeenCalled()
})
