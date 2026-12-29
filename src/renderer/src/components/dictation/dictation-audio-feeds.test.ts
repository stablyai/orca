import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDictationAudioFeeds } from './dictation-audio-feeds'
import { createDictationKeptRecording } from './dictation-kept-recording'
import { createDictationTranscriptDelivery } from './dictation-transcript-delivery'

// A frame lost after Stop must mark the recording cut off before an automatic send is claimed.
describe('dictation audio feeds', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('waits for a feed that fails after the wait began, and records its loss first', async () => {
    const feeds = createDictationAudioFeeds()
    let fail!: (error: Error) => void
    let lost = false
    feeds.track(
      new Promise((_resolve, reject) => {
        fail = reject
      }).catch(() => {
        lost = true
      })
    )
    let lostWhenSettled: boolean | null = null
    const waited = feeds.settled(5000).then((whole) => {
      lostWhenSettled = lost
      return whole
    })
    await Promise.resolve()
    expect(lostWhenSettled).toBeNull()
    fail(new Error('feed refused'))
    await expect(waited).resolves.toBe(true)
    expect(lostWhenSettled).toBe(true)
  })

  it('gives up on a feed that never settles, so the words stay a draft', async () => {
    vi.useFakeTimers()
    const feeds = createDictationAudioFeeds()
    feeds.track(new Promise(() => {}))
    const waited = feeds.settled(2000)
    await vi.advanceTimersByTimeAsync(2000)
    await expect(waited).resolves.toBe(false)
  })

  it('never makes a recording wait on a feed an earlier one left hanging', async () => {
    const earlier = createDictationKeptRecording(null, createDictationTranscriptDelivery(), {})
    earlier.feeds.track(new Promise(() => {}))
    const next = createDictationKeptRecording(null, createDictationTranscriptDelivery(), {})
    await expect(next.feeds.settled(0)).resolves.toBe(true)
  })
})
