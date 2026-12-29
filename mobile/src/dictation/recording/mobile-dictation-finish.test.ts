import { describe, expect, it, vi } from 'vitest'
import type { DictationCaptureEnd } from '../../platform/audio-capture/dictation-capture-contract'
import type { MobileDictationRun } from './mobile-dictation-engine-run'
import { finishMobileDictation } from './mobile-dictation-finish'

// Neither engine's finish is reached here; stubbing them keeps their native imports out.
vi.mock('./mobile-dictation-engine-run', () => ({
  finishMobileDictationOnDevice: vi.fn(),
  settleMobileDictation: vi.fn()
}))
vi.mock('./mobile-dictation-desktop-start', () => ({ finishDesktopDictation: vi.fn() }))

// A Stop that lost the last audio must keep its own dictation a draft, and never another one.
function computerRun(audioPhase: 'holding' | 'sending') {
  const run = {
    activeId: { current: 'dictation-a' },
    client: { current: {} },
    engine: { current: { kind: 'host' } },
    status: { current: 'recording' },
    audioPhase: { current: audioPhase },
    generation: { current: 1 },
    enabled: { current: true },
    stopWhenStarted: { current: false },
    cutShort: { current: false },
    pendingChunks: { current: new Set<Promise<void>>() },
    applyStatus: (next: string) => {
      run.status.current = next
    },
    failActiveDictation: () => {}
  }
  return run
}

function finish(
  run: ReturnType<typeof computerRun>,
  end: () => Promise<DictationCaptureEnd>
): Promise<void> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: both cases return before finish reads a member this run leaves out.
  return finishMobileDictation(run as unknown as MobileDictationRun, { end }, 'no speech')
}

describe('finishMobileDictation lost tail', () => {
  it('keeps the lost tail of a Stop made while a fallback waits for the computer to start', async () => {
    const run = computerRun('holding')
    await finish(run, async () => ({ tailLost: true }))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(run.stopWhenStarted.current).toBe(true)
    expect(run.cutShort.current).toBe(true)
  })

  it("never marks a newer dictation cut short when an older Stop's tail is lost late", async () => {
    const run = computerRun('sending')
    let answer!: (ended: DictationCaptureEnd) => void
    const finishing = finish(
      run,
      () =>
        new Promise((resolve) => {
          answer = resolve
        })
    )
    // A cancel, then a new dictation, before the older stop answers.
    run.activeId.current = 'dictation-b'
    run.generation.current += 1
    run.cutShort.current = false
    answer({ tailLost: true })
    await finishing
    expect(run.cutShort.current).toBe(false)
  })
})
