// @vitest-environment happy-dom

import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  pauseReplySpeech,
  playReplySpeech,
  readReplySpeech,
  resumeReplySpeech,
  stopReplySpeech
} from './reply-speech-player'

type FakeUtterance = {
  text: string
  onstart?: () => void
  onend: (() => void) | null
  onerror: (() => void) | null
}
let queue: FakeUtterance[] = []
const spoken: string[] = []
let engineSpeaking = false

/** The engine finishes the utterance it is playing, as a real one does when a sentence ends. */
function finishCurrent(): void {
  queue.shift()?.onend?.()
}

beforeEach(() => {
  queue = []
  spoken.length = 0
  engineSpeaking = false
  vi.stubGlobal(
    'SpeechSynthesisUtterance',
    class {
      voice: unknown = null
      lang = ''
      rate = 1
      onend: (() => void) | null = null
      onerror: (() => void) | null = null
      constructor(public text: string) {}
    }
  )
  vi.stubGlobal('speechSynthesis', {
    speak: (utterance: FakeUtterance) => {
      spoken.push(utterance.text)
      queue.push(utterance)
    },
    // A real cancel reports the playing utterance as interrupted, after the fact.
    cancel: () => {
      const dropped = queue
      queue = []
      queueMicrotask(() => dropped.forEach((utterance) => utterance.onerror?.()))
    },
    get speaking() {
      return engineSpeaking
    },
    pending: false
  })
})

afterEach(() => {
  stopReplySpeech()
  vi.unstubAllGlobals()
})

const THREE = 'First sentence here. Second sentence here. Third sentence here.'

it('reads a reply sentence by sentence and settles when it ends', async () => {
  const done = vi.fn()
  void playReplySpeech('a', THREE, null, 1).then(done)
  expect(readReplySpeech()).toEqual({ key: 'a', status: 'speaking' })
  finishCurrent()
  finishCurrent()
  finishCurrent()
  await Promise.resolve()
  expect(spoken).toEqual(['First sentence here.', 'Second sentence here.', 'Third sentence here.'])
  expect(readReplySpeech()).toEqual({ key: null, status: 'idle' })
  expect(done).toHaveBeenCalledOnce()
})

it('resumes from the sentence it paused in, ignoring the interrupted utterance', async () => {
  const done = vi.fn()
  void playReplySpeech('a', THREE, null, 1).then(done)
  finishCurrent()
  pauseReplySpeech()
  await Promise.resolve()
  expect(readReplySpeech()).toEqual({ key: 'a', status: 'paused' })
  // The interrupted second sentence did not advance the reply.
  expect(spoken).toEqual(['First sentence here.', 'Second sentence here.'])
  expect(done).not.toHaveBeenCalled()
  resumeReplySpeech()
  expect(readReplySpeech()).toEqual({ key: 'a', status: 'speaking' })
  finishCurrent()
  finishCurrent()
  await Promise.resolve()
  expect(spoken).toEqual([
    'First sentence here.',
    'Second sentence here.',
    'Second sentence here.',
    'Third sentence here.'
  ])
  expect(done).toHaveBeenCalledOnce()
})

it('plays one reply at a time: starting another stops and settles the first', async () => {
  const first = vi.fn()
  void playReplySpeech('a', THREE, null, 1).then(first)
  void playReplySpeech('b', 'Other reply.', null, 1)
  await Promise.resolve()
  expect(first).toHaveBeenCalledOnce()
  expect(readReplySpeech()).toEqual({ key: 'b', status: 'speaking' })
  await Promise.resolve()
  // The first reply's interrupted utterance must not advance or end the second.
  expect(spoken).toEqual(['First sentence here.', 'Other reply.'])
  expect(readReplySpeech().key).toBe('b')
})

it('stops only the named reply, and a paused reply can be stopped', async () => {
  const done = vi.fn()
  void playReplySpeech('a', THREE, null, 1).then(done)
  stopReplySpeech('b')
  expect(readReplySpeech().key).toBe('a')
  pauseReplySpeech()
  stopReplySpeech('a')
  await Promise.resolve()
  expect(readReplySpeech()).toEqual({ key: null, status: 'idle' })
  expect(done).toHaveBeenCalledOnce()
})

it('gives up on a voice that never starts, and lets a started one run long', async () => {
  vi.useFakeTimers()
  let how = 'speaking'
  void playReplySpeech('a', 'One sentence.', null, 1).then((end) => (how = end))
  await vi.advanceTimersByTimeAsync(10_000)
  expect(how).toBe('failed')

  how = 'speaking'
  void playReplySpeech('b', 'One sentence.', null, 1).then((end) => (how = end))
  engineSpeaking = true
  queue.at(-1)!.onstart?.()
  await vi.advanceTimersByTimeAsync(600_000)
  expect(how).toBe('speaking')
  // Finished without an end event.
  engineSpeaking = false
  await vi.advanceTimersByTimeAsync(1_200_000)
  expect(how).toBe('finished')
  vi.useRealTimers()
})
