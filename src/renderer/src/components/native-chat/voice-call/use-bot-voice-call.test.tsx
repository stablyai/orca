// @vitest-environment happy-dom

import { act, cleanup, render, renderHook } from '@testing-library/react'
import { createRef } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import type { NativeChatComposerInput } from '../composer/editor/native-chat-composer-input'
import { useAppStore } from '@/store'
import { publishDictationMeter } from '../../dictation/dictation-meter-store'
import { DICTATION_CONTROL_EVENT } from '../../dictation/dictation-control-events'
import { captureInsertionTarget } from '../../dictation/dictation-insertion-target'
import {
  createDictationKeptRecording,
  type DictationKeptRecording
} from '../../dictation/dictation-kept-recording'
import {
  canStartDictation,
  initialDictationSession,
  transitionDictationSession,
  type DictationSession,
  type DictationSessionEvent
} from '../../dictation/dictation-session-machine'
import { createDictationTranscriptDelivery } from '../../dictation/dictation-transcript-delivery'
import { useDictationQueuedSend } from '../../dictation/use-dictation-queued-send'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '../drafts/native-chat-composer-draft-store'
import { clearNativeChatComposerDraftsForTests } from '../drafts/native-chat-draft-reset'
import { useNativeChatComposerEditSession } from '../queue/editing/use-native-chat-composer-edit-session'
import type { NativeChatComposerHandle } from '../composer/native-chat-composer-types'
import { useBotVoiceCall, type BotVoiceCall } from './use-bot-voice-call'
import { playReplySpeech, readReplySpeech, stopReplySpeech } from './reply-speech-player'

vi.mock('../composer/pickers/use-native-chat-picker-command-dispatch', () => ({
  useNativeChatPickerCommandDispatch: () => () => {}
}))

const spoken: string[] = []
let dictation: ReturnType<typeof installDictation>

type EditSessionArgs = Parameters<typeof useNativeChatComposerEditSession>[0]
const noop = (): void => {}

/** A composer's real draft registration on a focusable box. */
function openComposer(draftScopeKey: string) {
  const box = document.createElement('div')
  box.tabIndex = 0
  document.body.append(box)
  const handle: NativeChatComposerHandle = {
    insertAgentReferences: () => false,
    focus: () => true,
    insertTypedText: () => false,
    acceptsText: () => true,
    appendText: noop,
    handlePasteEvent: noop,
    pasteFromClipboard: noop,
    contains: () => false
  }
  renderHook(() =>
    useNativeChatComposerEditSession({
      editSession: undefined,
      root: { current: box },
      handle: { current: handle },
      ref: createRef<NativeChatComposerHandle>(),
      draftScopeKey,
      agent: 'claude',
      structuredTransport: undefined,
      sendStructured: noop,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub; the picker dispatch that reads it is mocked above.
      ptyCommandRouting: {} as EditSessionArgs['ptyCommandRouting'],
      setNotice: noop,
      disabled: false,
      sendHeld: false,
      submission: { send: noop, messageDelivery: true },
      peekSendClassification: () => 'chat',
      completeItem: noop
    })
  )
  const textareaRef = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the call only focuses it.
    current: { focus: () => box.focus() } as unknown as NativeChatComposerInput
  }
  return {
    textareaRef,
    focus: () => box.focus(),
    draft: () => readNativeChatComposerDraft(draftScopeKey).text,
    type: (text: string) => updateNativeChatComposerDraft(draftScopeKey, { text }, 'immediate')
  }
}

/** The controller's session, delivery and queued send, without the microphone and engine. */
function installDictation() {
  const sessionRef: { current: DictationSession } = { current: initialDictationSession }
  const keptRef: { current: DictationKeptRecording | null } = { current: null }
  const queued = renderHook(() => useDictationQueuedSend(sessionRef, keptRef))
  const dispatch = (event: DictationSessionEvent): void => {
    const previous = sessionRef.current
    const next = transitionDictationSession(previous, event)
    sessionRef.current = next
    if (next.phase !== previous.phase) {
      useAppStore.getState().setDictationState(next.phase)
      if (next.phase === 'idle' || next.phase === 'error') {
        queued.result.current.clear()
      }
    }
  }
  const control = async (event: Event): Promise<void> => {
    const action: unknown = event instanceof CustomEvent ? event.detail : null
    if (action !== 'start') {
      dispatch({ type: action === 'stop' ? 'stop' : 'cancel' })
      return
    }
    if (!canStartDictation(sessionRef.current.phase)) {
      return
    }
    const target = captureInsertionTarget()
    // The real controller checks the speech model before it starts.
    await Promise.resolve()
    keptRef.current = createDictationKeptRecording(target, createDictationTranscriptDelivery(), {})
    dispatch({ type: 'start' })
    dispatch({ type: 'engine-ready' })
  }
  const listener = (event: Event): void => void control(event)
  document.addEventListener(DICTATION_CONTROL_EVENT, listener)
  return {
    phase: () => sessionRef.current.phase,
    /** A failed recording, kept for Retry. */
    fail: () => act(() => dispatch({ type: 'fail' })),
    uninstall: () => document.removeEventListener(DICTATION_CONTROL_EVENT, listener),
    final: async (text: string) => {
      await act(async () => {
        dispatch({ type: 'final-text' })
        keptRef.current!.deliver(text, keptRef.current!.target)
      })
    },
    /** Lands a stopped recording; `complete: false` is one that didn't transcribe it all. */
    finish: async ({ complete } = { complete: true }) => {
      await act(async () => {
        await queued.result.current.release(sessionRef.current.run, complete)
        dispatch({ type: 'ended' })
      })
    }
  }
}

/** The user speaks and pauses long enough to end the turn. */
function speakAndPause(): void {
  act(() => {
    publishDictationMeter({ level: 0.5, isSpeaking: true, isClipping: false })
    publishDictationMeter({ level: 0, isSpeaking: false, isClipping: false })
  })
  act(() => vi.advanceTimersByTime(1600))
}

function mountCall(composer: ReturnType<typeof openComposer>) {
  let call: BotVoiceCall | null = null
  const send = vi.fn(async (_words: string) => true)
  function Harness({ messages, isWorking }: { messages: NativeChatMessage[]; isWorking: boolean }) {
    call = useBotVoiceCall({ messages, isWorking, textareaRef: composer.textareaRef, send })
    return null
  }
  const before = [message('u1', 'user', 'Hi'), message('a1', 'assistant', 'Hello.')]
  const view = render(<Harness messages={before} isWorking={false} />)
  return { view, Harness, send, before, call: () => call! }
}

beforeEach(() => {
  vi.useFakeTimers()
  useAppStore.getState().setDictationState('idle')
  dictation = installDictation()
  spoken.length = 0
  const voice = { name: 'Test', voiceURI: 'test', lang: 'en-US', default: true, localService: true }
  vi.stubGlobal(
    'SpeechSynthesisUtterance',
    class {
      voice: unknown = null
      lang = ''
      rate = 1
      constructor(public text: string) {}
      addEventListener(): void {}
    }
  )
  vi.stubGlobal('speechSynthesis', {
    getVoices: () => [voice],
    speak: (utterance: { text: string }) => spoken.push(utterance.text),
    cancel: () => {},
    speaking: false,
    pending: false,
    addEventListener: () => {},
    removeEventListener: () => {}
  })
})

afterEach(() => {
  cleanup()
  dictation.uninstall()
  stopReplySpeech(readReplySpeech().key ?? '')
  clearNativeChatComposerDraftsForTests()
  document.body.replaceChildren()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function message(id: string, role: 'user' | 'assistant', text: string): NativeChatMessage {
  return {
    id,
    role,
    blocks: [{ type: 'text', text }],
    timestamp: null,
    source: 'transcript'
  }
}

/** Starts a call in a chat holding one exchange, speaks, pauses, and returns once the turn is sent. */
async function startCallAndSend() {
  const mounted = mountCall(openComposer('agent-session:one'))
  await act(async () => mounted.call().start())
  await dictation.final('Say done')
  speakAndPause()
  await dictation.finish()
  expect(mounted.send).toHaveBeenCalledExactlyOnceWith('Say done')
  const sent = [...mounted.before, message('u2', 'user', 'Say done')]
  return { ...mounted, sent }
}

it('speaks a reply that is in the transcript when the turn stops working', async () => {
  const { view, Harness, sent, call } = await startCallAndSend()
  view.rerender(<Harness messages={sent} isWorking />)
  view.rerender(
    <Harness messages={[...sent, message('a2', 'assistant', 'Done.')]} isWorking={false} />
  )
  act(() => vi.advanceTimersByTime(2000))
  expect(spoken).toEqual(['Done.'])
  expect(call().phase).toBe('speaking')
})

it('speaks a reply that lands after the turn stops working', async () => {
  const { view, Harness, sent, call } = await startCallAndSend()
  view.rerender(<Harness messages={sent} isWorking />)
  // The turn stops before its final words reach the transcript.
  view.rerender(<Harness messages={sent} isWorking={false} />)
  act(() => vi.advanceTimersByTime(50))
  view.rerender(
    <Harness messages={[...sent, message('a2', 'assistant', 'Done.')]} isWorking={false} />
  )
  act(() => vi.advanceTimersByTime(2000))

  expect(spoken).toEqual(['Done.'])
  expect(call().phase).toBe('speaking')
})

it("never reads the previous turn's reply while the sent message hasn't landed", async () => {
  const { view, Harness, sent, call } = await startCallAndSend()
  const before = sent.slice(0, -1)
  view.rerender(<Harness messages={before} isWorking />)
  view.rerender(<Harness messages={before} isWorking={false} />)
  act(() => vi.advanceTimersByTime(2000))
  expect(spoken).toEqual([])
  view.rerender(
    <Harness messages={[...sent, message('a2', 'assistant', 'Done.')]} isWorking={false} />
  )
  act(() => vi.advanceTimersByTime(1000))
  expect(spoken).toEqual(['Done.'])
  expect(call().phase).toBe('speaking')
})

it("shows the call's speech on the reply it reads, whose Stop sends the call back to listening", async () => {
  const { view, Harness, sent, call } = await startCallAndSend()
  view.rerender(<Harness messages={sent} isWorking />)
  view.rerender(
    <Harness messages={[...sent, message('a2', 'assistant', 'Done.')]} isWorking={false} />
  )
  act(() => vi.advanceTimersByTime(1000))
  expect(readReplySpeech()).toEqual({ key: 'a2', status: 'speaking' })
  await act(async () => stopReplySpeech('a2'))
  expect(call().phase).toBe('listening')
})

it('waits muted instead of opening the mic when another reply is read over the call', async () => {
  const { view, Harness, sent, call } = await startCallAndSend()
  view.rerender(<Harness messages={sent} isWorking />)
  view.rerender(
    <Harness messages={[...sent, message('a2', 'assistant', 'Done.')]} isWorking={false} />
  )
  act(() => vi.advanceTimersByTime(1000))
  await act(async () => void playReplySpeech('a1', 'Hello.', null, 1))
  expect(readReplySpeech()).toEqual({ key: 'a1', status: 'speaking' })
  expect(call().phase).toBe('listening')
  expect(call().muted).toBe(true)
})

it('sends only what was spoken, leaving typed words and an interrupted dictation in the draft', async () => {
  const composer = openComposer('agent-session:one')
  const { call, send } = mountCall(composer)
  composer.type('typed earlier')
  composer.focus()
  await act(async () => {
    document.dispatchEvent(new CustomEvent(DICTATION_CONTROL_EVENT, { detail: 'start' }))
  })
  await dictation.final('dictated for later')
  await act(async () => call().start())
  expect(dictation.phase()).toBe('stopping')
  await dictation.finish()
  await dictation.final('spoken in the call')
  speakAndPause()
  await dictation.finish()

  expect(send).toHaveBeenCalledExactlyOnceWith('spoken in the call')
  expect(composer.draft()).toBe('typed earlier dictated for later')
})

it('waits muted instead of starting over a recording kept for Retry', async () => {
  const { call } = mountCall(openComposer('agent-session:one'))
  dictation.fail()
  await act(async () => call().start())
  expect(dictation.phase()).toBe('error')
  expect(call().muted).toBe(true)
})

it('keeps a restarted call open when an earlier turn is refused late', async () => {
  const { call, send } = mountCall(openComposer('agent-session:one'))
  let refuse = (): void => {}
  send.mockImplementationOnce(
    () => new Promise<boolean>((resolve) => (refuse = () => resolve(false)))
  )
  await act(async () => call().start())
  speakAndPause()
  await dictation.final('what broke')
  await dictation.finish()
  act(() => call().end())
  await act(async () => call().start())
  await act(async () => refuse())
  expect(send).toHaveBeenCalledOnce()
  expect(call().muted).toBe(false)
})

it('keeps a turn that did not transcribe completely as a draft and mutes', async () => {
  const composer = openComposer('agent-session:one')
  const { call, send } = mountCall(composer)
  await act(async () => call().start())
  await dictation.final('half a sent')
  speakAndPause()
  await dictation.finish({ complete: false })

  expect(send).not.toHaveBeenCalled()
  expect(composer.draft()).toBe('half a sent')
  expect(call().muted).toBe(true)
})

it("ends the first composer's call when a second starts, sending only the second's words", async () => {
  const first = openComposer('agent-session:one')
  const second = openComposer('agent-session:other')
  second.type('unsent note')
  const callA = mountCall(first)
  const callB = mountCall(second)
  await act(async () => callA.call().start())
  await dictation.final('for the first bot')
  await act(async () => callB.call().start())
  expect(callA.call().phase).toBe('off')
  await dictation.final('for the second bot')
  speakAndPause()
  await dictation.finish()

  expect(callA.send).not.toHaveBeenCalled()
  expect(callB.send).toHaveBeenCalledExactlyOnceWith('for the second bot')
  expect(first.draft()).toBe('for the first bot')
  expect(second.draft()).toBe('unsent note')
})
