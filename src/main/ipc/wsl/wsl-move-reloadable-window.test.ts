import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { afterEach, expect, it, vi } from 'vitest'
import {
  holdWslMoveWindowWrites,
  isWslMoveWindowWriteHeld,
  lockWslMoveWindows,
  reloadWslMoveWindowWithWritesHeld,
  setWslMoveReloadableWindows
} from '../../persistence/moving-wsl-projects/quiescence/wsl-move-window-write-hold'

vi.mock('../../window/renderer-relays/wsl-move-typing-lock', () => ({
  askWindowToLockTyping: async () => ({ saved: true, unsavedFiles: [] }),
  askWindowForUnsavedFiles: async () => [],
  unlockWindowTyping: () => {}
}))

import { wslMoveReloadableWindow } from './wsl-move-reloadable-window'

function fakeContents(): WebContents {
  const contents = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    reload: () => {}
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reload uses only these and the events.
  return contents as unknown as WebContents
}

afterEach(() => setWslMoveReloadableWindows(() => []))

it.each([
  ['crashes', ['render-process-gone']],
  ['cannot load', ['did-fail-load', {}, -102, 'refused', 'app://', true]]
] as const)('lets the other windows save again when one %s in the reload', async (_how, event) => {
  const main = fakeContents()
  const project = fakeContents()
  setWslMoveReloadableWindows(() => [main, project].map(wslMoveReloadableWindow))
  await lockWslMoveWindows()
  holdWslMoveWindowWrites()
  reloadWslMoveWindowWithWritesHeld()

  main.emit('did-finish-load')
  expect(isWslMoveWindowWriteHeld()).toBe(true)
  const [name, ...args] = event
  Reflect.apply(EventEmitter.prototype.emit, project, [name, ...args])
  expect(isWslMoveWindowWriteHeld()).toBe(false)
})
