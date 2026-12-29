import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BridgeAudioChunk } from '../../mobile-web-shell/bridge/native-capabilities/bridge-audio-verbs'
import { createPageDictationCapture } from './dictation-capture.web'

// A stop that loses the last audio must say so, or a truncated dictation could send itself as whole.
function pageCapture(
  stopAudio: () => Promise<{ stopped: boolean; base64: string; droppedBytes: number }>
) {
  const reads: ((reply: BridgeAudioChunk) => void)[] = []
  const capture = createPageDictationCapture(
    {
      startAudio: async () => ({ started: true, sampleRate: 16000, permission: 'granted' }),
      readAudio: () => new Promise((resolve) => reads.push(resolve)),
      stopAudio
    },
    10
  )
  return { capture, reads }
}

describe('page dictation capture stop', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('reports a lost tail when the shell refuses the stop, without failing it', async () => {
    const { capture } = pageCapture(() => Promise.reject(new Error('refused')))
    await expect(capture.end()).resolves.toEqual({ tailLost: true })
  })

  it('still reports an interruption that arrives during the stop, but not the stop itself', async () => {
    vi.useFakeTimers()
    const { capture, reads } = pageCapture(async () => ({
      stopped: true,
      base64: '',
      droppedBytes: 0
    }))
    const interruptions: string[] = []
    capture.onInterruption(() => interruptions.push('interrupted'))
    capture.begin()
    await vi.advanceTimersByTimeAsync(25)
    expect(reads.length).toBeGreaterThanOrEqual(2)
    const ending = capture.end()
    reads[0]({ base64: '', droppedBytes: 0, recording: false, interruption: null })
    await Promise.resolve()
    expect(interruptions).toEqual([])
    reads[1]({ base64: '', droppedBytes: 0, recording: false, interruption: 'began' })
    await ending
    expect(interruptions).toEqual(['interrupted'])
  })
})
