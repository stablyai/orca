// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPageAudioPlayer } from './page-audio-player'

describe('createPageAudioPlayer', () => {
  let elements: HTMLMediaElement[]
  let revoked: string[]
  let urls = 0

  beforeEach(() => {
    elements = []
    revoked = []
    // The player makes one element and plays it inside the tap; record it as it plays.
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (
      this: HTMLMediaElement
    ) {
      if (!elements.includes(this)) {
        elements.push(this)
      }
      return Promise.resolve()
    })
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:test/${++urls}`)
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url: string) => {
      revoked.push(url)
    })
  })
  afterEach(() => vi.restoreAllMocks())

  it("play() resolves on 'ended' and reuses the element", async () => {
    const player = createPageAudioPlayer(document)
    player.unlock()
    let done = false
    const playing = player.play(new Uint8Array([1, 2]), 'audio/mpeg').then(() => {
      done = true
    })
    await Promise.resolve()
    expect(done).toBe(false)
    expect(elements).toHaveLength(1)
    elements[0].dispatchEvent(new Event('ended'))
    await playing
    expect(done).toBe(true)
  })

  it("play() rejects on 'error' so the reply ends instead of skipping silently", async () => {
    const player = createPageAudioPlayer(document)
    const playing = player.play(new Uint8Array([1]), 'audio/mpeg')
    await Promise.resolve()
    elements[0].dispatchEvent(new Event('error'))
    await expect(playing).rejects.toThrow()
  })

  it('play() ends the reply when iOS pauses the audio (call, Siri, AirPods out)', async () => {
    const player = createPageAudioPlayer(document)
    const playing = player.play(new Uint8Array([1]), 'audio/mpeg')
    await Promise.resolve()
    Object.defineProperty(elements[0], 'paused', { value: true, configurable: true })
    Object.defineProperty(elements[0], 'ended', { value: false, configurable: true })
    elements[0].dispatchEvent(new Event('pause'))
    await expect(playing).rejects.toThrow()
  })

  it("ignores the pause that comes just before 'ended'", async () => {
    const player = createPageAudioPlayer(document)
    const playing = player.play(new Uint8Array([1]), 'audio/mpeg')
    await Promise.resolve()
    Object.defineProperty(elements[0], 'paused', { value: true, configurable: true })
    Object.defineProperty(elements[0], 'ended', { value: true, configurable: true })
    elements[0].dispatchEvent(new Event('pause'))
    elements[0].dispatchEvent(new Event('ended'))
    await expect(playing).resolves.toBeUndefined()
  })

  it('stop() resolves a pending play and revokes its URL', async () => {
    const player = createPageAudioPlayer(document)
    const playing = player.play(new Uint8Array([1]), 'audio/mpeg')
    const url = elements[0].src
    player.stop()
    await expect(playing).resolves.toBeUndefined()
    expect(revoked).toContain(url)
  })

  it('revokes the previous URL when the source changes', async () => {
    const player = createPageAudioPlayer(document)
    player.unlock()
    const silent = elements[0].src
    void player.play(new Uint8Array([1]), 'audio/mpeg')
    expect(revoked).toContain(silent)
  })
})
