// @vitest-environment happy-dom

import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useDictationMediaPause } from './use-dictation-media-pause'

function createTestMediaPause(players: {
  pausePlaying: () => Promise<string[]>
  resume: (paused: readonly string[]) => Promise<void>
}): { pause: () => Promise<boolean>; resume: () => Promise<void> } {
  let paused: readonly string[] = []
  let queue: Promise<unknown> = Promise.resolve()
  const serialize = <T,>(operation: () => Promise<T>): Promise<T> => {
    const next = queue.then(operation)
    queue = next.catch(() => undefined)
    return next
  }
  return {
    pause: () =>
      serialize(async () => {
        if (paused.length > 0) {
          return false
        }
        paused = await players.pausePlaying()
        return paused.length > 0
      }),
    resume: () =>
      serialize(async () => {
        const resuming = paused
        paused = []
        if (resuming.length > 0) {
          await players.resume(resuming)
        }
      })
  }
}

type TestCapture = {
  start: () => Promise<void>
  stop: () => void
  finish: () => Promise<void>
}
type HookResult = ReturnType<typeof useDictationMediaPause<void, TestCapture>>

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
    options: {
      startCapture?: () => Promise<void>
      finishCapture?: () => Promise<void>
      pausePlaying?: () => Promise<string[]>
    } = {}
  ): { current: () => HookResult; unmount: () => void } {
    const mediaPause = createTestMediaPause({
      pausePlaying:
        options.pausePlaying ??
        (async () => {
          events.push('pause')
          if (!playingRef.playing) {
            return []
          }
          playingRef.playing = false
          return ['spotify']
        }),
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
      start:
        options.startCapture ??
        (async () => {
          events.push('capture-start')
        }),
      stop: () => undefined,
      finish: options.finishCapture ?? (async () => undefined)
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

    expect(await starting).toBe(false)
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
    expect(await firstStart).toBe(true)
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
    expect(await secondStart).toBe(true)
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

  it('waits for pause completion even with a 0 ms start delay and resumes immediately when capture fails', async () => {
    const playingRef = { playing: true }
    const events: string[] = []
    let finishPause: (paused: string[]) => void = () => undefined
    const hook = mountHook(
      {
        pauseMediaWhileDictating: true,
        pauseMediaStartDelayMs: 0,
        pauseMediaResumeDelayMs: 3000
      },
      playingRef,
      events,
      {
        pausePlaying: () => {
          events.push('pause')
          return new Promise<string[]>((resolve) => (finishPause = resolve))
        },
        startCapture: async () => {
          events.push('capture-start')
          throw new Error('NotAllowedError')
        }
      }
    )

    const starting = hook.current().start(undefined, () => true)
    await act(async () => {
      await Promise.resolve()
    })
    // Capture must not begin before the pause finishes.
    expect(events).toEqual(['pause'])

    playingRef.playing = false
    finishPause(['spotify'])
    await expect(starting).rejects.toThrow('NotAllowedError')
    await act(async () => {
      await Promise.resolve()
    })
    expect(events).toEqual(['pause', 'capture-start', 'resume:spotify'])
    expect(playingRef.playing).toBe(true)
  })

  it('prevents a canceled start or stale stop-tail from releasing a newer dictation hold', async () => {
    const playingRef = { playing: true }
    const events: string[] = []
    let finishFirstPause: (paused: string[]) => void = () => undefined
    let resolveStopTail: () => void = () => undefined
    const hook = mountHook(
      {
        pauseMediaWhileDictating: true,
        pauseMediaStartDelayMs: 0,
        pauseMediaResumeDelayMs: 2000
      },
      playingRef,
      events,
      {
        pausePlaying: () => {
          events.push('pause')
          return new Promise<string[]>((resolve) => (finishFirstPause = resolve))
        },
        finishCapture: () => new Promise<void>((resolve) => (resolveStopTail = resolve))
      }
    )

    // Start A is canceled while its pause is still pending, and start B takes over immediately.
    let aLive = true
    const startA = hook.current().start(undefined, () => aLive)
    await act(async () => {
      await Promise.resolve()
    })
    aLive = false
    const startB = hook.current().start(undefined, () => true)

    playingRef.playing = false
    finishFirstPause(['spotify'])
    await act(async () => {
      await Promise.resolve()
    })
    expect(await startA).toBe(false)
    expect(await startB).toBe(true)
    expect(events).toEqual(['pause', 'capture-start'])

    // Start B begins stopping (in stop tail), then start C begins before B's stop tail resolves.
    const finishingB = hook.current().finish()
    const startC = hook.current().start(undefined, () => true)
    await act(async () => {
      await Promise.resolve()
    })
    expect(await startC).toBe(true)

    // B's stale stop tail resolves: must NOT release C's hold.
    resolveStopTail()
    await act(async () => {
      await finishingB
      await vi.advanceTimersByTimeAsync(2500)
    })
    expect(events).toEqual(['pause', 'capture-start', 'capture-start'])
  })

  it('invalidates a pending start on unmount so capture never begins after teardown', async () => {
    const playingRef = { playing: true }
    const events: string[] = []
    let finishPause: (paused: string[]) => void = () => undefined
    const hook = mountHook(
      {
        pauseMediaWhileDictating: true,
        pauseMediaStartDelayMs: 300,
        pauseMediaResumeDelayMs: 0
      },
      playingRef,
      events,
      {
        pausePlaying: () => {
          events.push('pause')
          return new Promise<string[]>((resolve) => (finishPause = resolve))
        }
      }
    )

    const starting = hook.current().start(undefined, () => true)
    await act(async () => {
      await Promise.resolve()
    })
    hook.unmount()
    playingRef.playing = false
    finishPause(['spotify'])
    await act(async () => {
      await Promise.resolve()
      await vi.advanceTimersByTimeAsync(1000)
    })

    expect(await starting).toBe(false)
    expect(events).toEqual(['pause', 'resume:spotify'])
  })

  it('waits out the start delay when a replacement start inherits an in-flight pause', async () => {
    const playingRef = { playing: true }
    const events: string[] = []
    let finishFirstPause: (paused: string[]) => void = () => undefined
    const hook = mountHook(
      {
        pauseMediaWhileDictating: true,
        pauseMediaStartDelayMs: 600,
        pauseMediaResumeDelayMs: 2000
      },
      playingRef,
      events,
      {
        pausePlaying: () => {
          events.push('pause')
          return new Promise<string[]>((resolve) => (finishFirstPause = resolve))
        }
      }
    )

    let aLive = true
    const startA = hook.current().start(undefined, () => aLive)
    await act(async () => {
      await Promise.resolve()
    })
    aLive = false
    const startB = hook.current().start(undefined, () => true)

    playingRef.playing = false
    finishFirstPause(['spotify'])
    await act(async () => {
      await Promise.resolve()
      await vi.advanceTimersByTimeAsync(599)
    })
    expect(await startA).toBe(false)
    expect(events).toEqual(['pause'])

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(await startB).toBe(true)
    expect(events).toEqual(['pause', 'capture-start'])
  })
})
