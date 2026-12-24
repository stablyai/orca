import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { whenDictationSettles } from './mobile-voice-call-mic-wait'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

function runningDictation() {
  const state: {
    isStarting: boolean
    isRecording: boolean
    isProcessing: boolean
    failure: { message: string } | null
  } = {
    isStarting: false,
    isRecording: true,
    isProcessing: false,
    failure: null
  }
  const listeners = new Set<() => void>()
  const stop = vi.fn(() => {
    state.isRecording = false
    state.isProcessing = true
  })
  const ready = vi.fn()
  const failed = vi.fn()
  whenDictationSettles(
    {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the wait reads only these fields.
      getDictation: () => state as never,
      subscribe: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      stop
    },
    ready,
    failed
  )
  return {
    stop,
    ready,
    failed,
    settle: (failure: { message: string } | null) => {
      Object.assign(state, { isProcessing: false, failure })
      listeners.forEach((listener) => listener())
      vi.runAllTimers()
    },
    retryBeforeCallback: () => {
      Object.assign(state, { isProcessing: false, failure: { message: 'offline' } })
      listeners.forEach((listener) => listener())
      Object.assign(state, { isProcessing: true, failure: null })
      listeners.forEach((listener) => listener())
      vi.runAllTimers()
    }
  }
}

it('stops a running dictation once and waits for its words before the call starts', () => {
  const dictation = runningDictation()
  expect(dictation.stop).toHaveBeenCalledOnce()
  expect(dictation.ready).not.toHaveBeenCalled()
  dictation.settle(null)
  expect(dictation.ready).toHaveBeenCalledOnce()
})

it('does not start over a recording already kept when the call starts', () => {
  const ready = vi.fn()
  const failed = vi.fn()
  const idle = { isStarting: false, isRecording: false, isProcessing: false }
  whenDictationSettles(
    {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the wait reads only these fields.
      getDictation: () => ({ ...idle, failure: { message: 'offline' } }) as never,
      subscribe: () => () => {},
      stop: vi.fn()
    },
    ready,
    failed
  )
  expect(ready).not.toHaveBeenCalled()
  expect(failed).toHaveBeenCalledOnce()
})

it('does not start over a recording kept for Retry', () => {
  const dictation = runningDictation()
  dictation.settle({ message: 'offline' })
  expect(dictation.ready).not.toHaveBeenCalled()
  expect(dictation.failed).toHaveBeenCalledOnce()
})

it('keeps waiting for a Retry that starts before the call does', () => {
  const dictation = runningDictation()
  dictation.retryBeforeCallback()
  expect(dictation.ready).not.toHaveBeenCalled()
  dictation.settle(null)
  expect(dictation.ready).toHaveBeenCalledOnce()
})
