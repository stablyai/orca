import { describe, expect, it } from 'vitest'
import {
  createOpenMicProgress,
  feedOpenMicStream,
  OPEN_MIC_NEEDS_VAD_ERROR
} from './stt-open-mic-stream'
import { VadPauseSegmenter, type VadStream } from './stt-vad-pause-segmenter'

describe('feedOpenMicStream', () => {
  it('fails the stream, with no speech left pending, once its detector breaks', async () => {
    const broken = async (): Promise<never> => {
      throw new Error('detector broke')
    }
    const vad: VadStream = { streamFeed: broken, streamFlush: broken }
    const segmenter = new VadPauseSegmenter(vad, 16000, 512)
    const pending: boolean[] = []
    const feed = feedOpenMicStream(
      { openMic: createOpenMicProgress(), segmenter },
      new Float32Array(1600),
      16000,
      {
        signal: undefined,
        canceled: () => false,
        transcribe: async () => 'words',
        reportPhrase: () => undefined,
        notePending: (value) => pending.push(value),
        postPartial: () => undefined
      }
    )
    await expect(feed).rejects.toThrow(OPEN_MIC_NEEDS_VAD_ERROR)
    expect(pending).toEqual([false])
    expect((await segmenter.flush()).reduce((total, part) => total + part.length, 0)).toBe(1600)
  })
})
