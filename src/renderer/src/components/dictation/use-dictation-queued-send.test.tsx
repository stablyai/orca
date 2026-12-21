// @vitest-environment happy-dom

import { Activity, useSyncExternalStore, type RefObject } from 'react'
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

it('sends once the words land even when the chat was hidden after Send', async () => {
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
  let release = async (_run: number, _confirmed: boolean): Promise<void> => {}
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
  await act(() => release(1, true))
  expect(sent.mock.calls).toEqual([['Reply only with the word mango.']])

  rerender(app(true))
  await act(async () => {})
  expect(sent).toHaveBeenCalledTimes(1)
})

it.each([
  { confirmed: true, expected: ['Please review this'] },
  { confirmed: false, expected: [] }
])(
  'lands the whole late-claimed draft and gates sending on confirmation ($confirmed)',
  async ({ confirmed, expected }) => {
    const root = { current: document.createElement('div') }
    const sessionRef: RefObject<DictationSession> = {
      current: { phase: 'listening', run: 1, sessionId: 'session', heardFinalText: true }
    }
    const deliver = createDictationTranscriptDelivery()
    const kept = createDictationKeptRecording(null, deliver, {})
    let draft = 'Please'
    const sent: string[] = []
    const unregister = registerDictationComposerTarget(
      root.current,
      (text) => {
        draft += ` ${text}`
        return true
      },
      'chat'
    )
    let release = async (_run: number, _confirmed: boolean): Promise<void> => {}
    let send = (): void => {}
    function Controller(): null {
      release = useDictationQueuedSend(sessionRef, { current: kept }).release
      send = useSendAfterDictation(root, () => sent.push(draft), 'chat')
      return null
    }
    try {
      render(<Controller />)
      deliver('review', null)
      act(() => send())
      expect(sent).toEqual([])
      deliver('this', kept.target)
      deliver.releaseHeld(undefined, kept.target)
      await act(() => release(1, confirmed))
      expect(draft).toBe('Please review this')
      await act(() => release(1, true))
      expect(sent).toEqual(expected)
    } finally {
      unregister()
    }
  }
)

it('submits a plain field only once the last dictated words land in it', async () => {
  const field = document.createElement('input')
  document.body.append(field)
  field.focus()
  const target = { kind: 'text' as const, element: field }
  const sessionRef: RefObject<DictationSession> = {
    current: { phase: 'listening', run: 1, sessionId: 'session', heardFinalText: true }
  }
  const deliver = createDictationTranscriptDelivery()
  const keptRef = { current: createDictationKeptRecording(target, deliver, {}) }
  const saved: string[] = []
  let release = async (_run: number, _confirmed: boolean): Promise<void> => {}
  let submit = (): void => {}
  function Controller(): null {
    release = useDictationQueuedSend(sessionRef, keptRef).release
    submit = useSendAfterDictation({ current: field }, () => saved.push(field.value))
    return null
  }
  try {
    render(<Controller />)
    deliver('Legal sign-off', target)
    await act(() => deliver.settled())
    act(() => submit())
    expect(saved).toEqual([])
    deliver('by Friday', target)
    await act(() => release(1, true))
    expect(saved).toEqual(['Legal sign-off by Friday'])
  } finally {
    field.remove()
  }
})
