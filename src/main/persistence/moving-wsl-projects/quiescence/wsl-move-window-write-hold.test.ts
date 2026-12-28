import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  WSL_MOVE_WINDOW_LOCK_LIMIT_MS,
  holdWslMoveWindowWrites,
  holdWslMoveWindowWritesForCommit,
  isWslMoveUnsavedTextSaved,
  isWslMoveWindowWriteHeld,
  lockWslMoveWindows,
  lockWslMoveWindowsForCommit,
  reloadWslMoveWindowWithWritesHeld,
  setWslMoveReloadableWindows,
  settleWslMoveWindowWriteHoldForCommit,
  unlockWslMoveWindows
} from './wsl-move-window-write-hold'

function fakeWindow() {
  let loaded = (): void => {}
  const state = { locked: false, reloads: 0 }
  // Whether main took the text of each locked save.
  const textTaken: boolean[] = []
  return {
    state,
    textTaken,
    finishLoad: () => loaded(),
    window: {
      isDestroyed: () => false,
      reload: () => {
        state.reloads += 1
      },
      lockAndSave: async () => {
        state.locked = true
        textTaken.push(!isWslMoveWindowWriteHeld() || isWslMoveUnsavedTextSaved())
        return { saved: true, unsavedFiles: [] }
      },
      unsavedFiles: async () => [],
      unlock: () => {
        state.locked = false
      },
      allowUnload: () => () => {},
      onPageLeft: () => () => {},
      onLoadedOrGone: (listener: () => void) => {
        loaded = listener
        return () => {}
      }
    }
  }
}

let main: ReturnType<typeof fakeWindow>
let project: ReturnType<typeof fakeWindow>
beforeEach(() => {
  vi.useFakeTimers()
  main = fakeWindow()
  project = fakeWindow()
  setWslMoveReloadableWindows(() => [main.window, project.window])
})
afterEach(() => {
  settleWslMoveWindowWriteHoldForCommit('m1', false)
  main.finishLoad()
  project.finishLoad()
  vi.useRealTimers()
})

it('reloads rather than unlocks when a rewrite outlasts the limit', async () => {
  await lockWslMoveWindowsForCommit('m1')
  holdWslMoveWindowWritesForCommit('m1')
  await lockWslMoveWindows()
  holdWslMoveWindowWrites()

  await vi.advanceTimersByTimeAsync(WSL_MOVE_WINDOW_LOCK_LIMIT_MS)
  await vi.advanceTimersToNextTimerAsync()

  expect(main.state).toEqual({ locked: true, reloads: 1 })
})

it('locks and saves again before the reload of a rewrite that outlasted the limit', async () => {
  await lockWslMoveWindows()
  holdWslMoveWindowWrites()
  expect(isWslMoveUnsavedTextSaved()).toBe(false)
  await vi.advanceTimersByTimeAsync(WSL_MOVE_WINDOW_LOCK_LIMIT_MS)
  await vi.advanceTimersToNextTimerAsync()
  main.state.locked = false
  main.finishLoad()
  project.finishLoad()

  holdWslMoveWindowWrites()
  reloadWslMoveWindowWithWritesHeld()
  await vi.advanceTimersByTimeAsync(0)
  await vi.advanceTimersToNextTimerAsync()

  expect(main.textTaken).toEqual([true, true])
  expect(main.state).toEqual({ locked: true, reloads: 2 })
})

it('reloads every window, and resumes saves once all have loaded', async () => {
  await lockWslMoveWindows()
  holdWslMoveWindowWrites()
  reloadWslMoveWindowWithWritesHeld()
  await vi.advanceTimersByTimeAsync(0)
  expect([main.state.reloads, project.state.reloads]).toEqual([1, 1])

  main.finishLoad()
  expect(isWslMoveWindowWriteHeld()).toBe(true)
  project.finishLoad()
  expect(isWslMoveWindowWriteHeld()).toBe(false)
})

it('keeps windows a rewrite will reload locked when a give-back stops', async () => {
  await lockWslMoveWindows()
  holdWslMoveWindowWrites()
  await lockWslMoveWindows('give-back')
  unlockWslMoveWindows()
  await vi.advanceTimersByTimeAsync(0)
  expect(main.state).toEqual({ locked: true, reloads: 0 })
  reloadWslMoveWindowWithWritesHeld()
  await vi.advanceTimersByTimeAsync(0)
  expect(main.state.reloads).toBe(1)
})
