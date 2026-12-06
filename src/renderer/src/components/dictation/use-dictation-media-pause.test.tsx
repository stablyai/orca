// @vitest-environment happy-dom

import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSystemMediaPause } from '../../../../main/speech/system-media-pause'
import { useDictationMediaPause } from './use-dictation-media-pause'

type TestCapture = {
  start: () => Promise<{ ok: true } | undefined>
  stop: () => void
  finish: () => Promise<void>
}
type HookResult = ReturnType<typeof useDictationMediaPause<void, { ok: true }, TestCapture>>

describe('useDictationMediaPause', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  function mountHook(
    voice: Parameters<typeof useDictationMediaPause>[0],
    playingRef: { playing: boolean },
    events: string[],
    startCapture: () => Promise<{ ok: true } | undefined> = async () => {
      events.push('capture-start')
      return { ok: true }
    }
  ): { current: () => HookResult; unmount: () => void } {
    const mediaPause = createSystemMediaPause({
      pausePlaying: async () => {
        events.push('pause')
        if (!playingRef.playing) {
          return []
        }
        playingRef.playing = false
        return ['spotify']
      },
      resume: async (paused) => {
        events.push(`resume:${paused.join(',')}`)
        playingRef.playing = true
      }
    })
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        speech: {
          pauseMedia: mediaPause.pause,
          resumeMedia: mediaPause.resume
        }
      }
    })

    let latest!: HookResult
    const capture: TestCapture = {
      start: startCapture,
      stop: () => undefined,
      finish: async () => undefined
    }

    function Harness(): null {
      latest = useDictationMediaPause(voice, capture)
      return null
    }

    const rendered = render(<Harness />)
    return { current: () => latest, unmount: rendered.unmount }
  }

  it('aborts the start delay on stop and resumes immediately without starting capture', async () => {
    const playingRef = { playing: true }
    const events: string[] = []
    const hook = mountHook(
      {
        pauseMediaWhileDictating: true,
        pauseMediaStartDelayMs: 600,
        pauseMediaResumeDelayMs: 2000
      },
      playingRef,
      events
    )

    let live = true
    const starting = hook.current().start(undefined, () => live)
    await act(async () => {
      await Promise.resolve()
    })
    expect(events).toEqual(['pause'])

    live = false
    await act(async () => {
      await hook.current().finish()
      await Promise.resolve()
    })

    expect(await starting).toBeUndefined()
    expect(events).toEqual(['pause', 'resume:spotify'])
    expect(playingRef.playing).toBe(true)
  })

  it('keeps media held when a second dictation starts during the resume delay and skips a second start delay', async () => {
    const playingRef = { playing: true }
    const events: string[] = []
    const hook = mountHook(
      {
        pauseMediaWhileDictating: true,
        pauseMediaStartDelayMs: 500,
        pauseMediaResumeDelayMs: 1500
      },
      playingRef,
      events
    )

    const firstStart = hook.current().start(undefined, () => true)
    await act(async () => {
      await Promise.resolve()
      await vi.advanceTimersByTimeAsync(500)
    })
    expect(await firstStart).toEqual({ ok: true })
    expect(events).toEqual(['pause', 'capture-start'])

    await act(async () => {
      await hook.current().finish()
      await vi.advanceTimersByTimeAsync(700)
    })
    expect(events).toEqual(['pause', 'capture-start'])

    // Second dictation starts mid-resume-delay: cancels resume, does not double-pause, skips start delay.
    const secondStart = hook.current().start(undefined, () => true)
    await act(async () => {
      await Promise.resolve()
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(await secondStart).toEqual({ ok: true })
    expect(events).toEqual(['pause', 'capture-start', 'capture-start'])

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000)
    })
    expect(events).toEqual(['pause', 'capture-start', 'capture-start'])

    await act(async () => {
      await hook.current().finish()
      await vi.advanceTimersByTimeAsync(1500)
    })
    expect(events).toEqual(['pause', 'capture-start', 'capture-start', 'resume:spotify'])
    expect(playingRef.playing).toBe(true)
  })

  it('resumes media immediately when microphone capture fails to start', async () => {
    const playingRef = { playing: true }
    const events: string[] = []
    const hook = mountHook(
      {
        pauseMediaWhileDictating: true,
        pauseMediaStartDelayMs: 0,
        pauseMediaResumeDelayMs: 3000
      },
      playingRef,
      events,
      async () => {
        throw new Error('NotAllowedError')
      }
    )

    await expect(hook.current().start(undefined, () => true)).rejects.toThrow('NotAllowedError')
    await act(async () => {
      await Promise.resolve()
    })
    expect(events).toEqual(['pause', 'resume:spotify'])
    expect(playingRef.playing).toBe(true)
  })
})
