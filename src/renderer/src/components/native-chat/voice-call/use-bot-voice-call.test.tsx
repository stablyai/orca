// @vitest-environment happy-dom

import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import { publishDictationMeter } from '../../dictation/dictation-meter-store'
import { useBotVoiceCall, type BotVoiceCall } from './use-bot-voice-call'
import { playReplySpeech, readReplySpeech, stopReplySpeech } from './reply-speech-player'

const spoken: string[] = []

beforeEach(() => {
  vi.useFakeTimers()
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
function startCallAndSend() {
  let call: BotVoiceCall | null = null
  const send = vi.fn()
  const textareaRef = { current: null }
  function Harness({ messages, isWorking }: { messages: NativeChatMessage[]; isWorking: boolean }) {
    call = useBotVoiceCall({ messages, isWorking, textareaRef, send })
    return null
  }
  const before = [message('u1', 'user', 'Hi'), message('a1', 'assistant', 'Hello.')]
  const view = render(<Harness messages={before} isWorking={false} />)
  act(() => call!.start())
  act(() => {
    publishDictationMeter({ level: 0.5, isSpeaking: true, isClipping: false })
    publishDictationMeter({ level: 0, isSpeaking: false, isClipping: false })
  })
  act(() => vi.advanceTimersByTime(1600))
  expect(send).toHaveBeenCalledOnce()
  const sentMessages = [...before, message('u2', 'user', 'Say done')]
  return { view, Harness, sent: sentMessages, call: () => call! }
}

it('speaks a reply that is in the transcript when the turn stops working', () => {
  const { view, Harness, sent, call } = startCallAndSend()
  view.rerender(<Harness messages={sent} isWorking />)
  view.rerender(
    <Harness messages={[...sent, message('a2', 'assistant', 'Done.')]} isWorking={false} />
  )
  act(() => vi.advanceTimersByTime(2000))
  expect(spoken).toEqual(['Done.'])
  expect(call().phase).toBe('speaking')
})

it('speaks a reply that lands after the turn stops working', () => {
  const { view, Harness, sent, call } = startCallAndSend()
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

it("never reads the previous turn's reply while the sent message hasn't landed", () => {
  const { view, Harness, sent, call } = startCallAndSend()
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
  const { view, Harness, sent, call } = startCallAndSend()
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
  const { view, Harness, sent, call } = startCallAndSend()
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
