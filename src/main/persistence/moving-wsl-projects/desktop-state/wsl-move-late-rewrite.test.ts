// A committed move whose window steps failed tries them again later, over windows the user types in.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { WslMoveUnsavedFile } from '../../../../shared/wsl-move/wsl-move-typing-lock'
import { wslMoveCutoverFixture } from '../../__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { seedWslMoveCutover } from '../../__fixtures__/wsl-mover/wsl-move-journal-seeding'
import type { Store } from '../../loading-store/store'
import { closeTestStores, createStore, testState } from '../../persistence-test-harness'
import { listWslMoveCutovers } from '../cutover-recovery/wsl-move-cutover-journal'
import {
  holdWslMoveWindowWritesForCommit,
  isWslMoveWindowWriteHeld,
  lockWslMoveWindowsForCommit,
  setWslMoveReloadableWindows,
  settleWslMoveWindowWriteHoldForCommit,
  type WslMoveReloadableWindow
} from '../quiescence/wsl-move-window-write-hold'
import { runWslMoveDesktopRewritePass } from './wsl-move-desktop-rewrite'
import {
  initializeWslMoveDesktopRewriteStores,
  resetWslMoveDesktopRewriteStoresForTests
} from './wsl-move-desktop-rewrite-stores'
import { registerWslMoveLocalAutomationsStore } from './wsl-move-local-automations-rewrite'
import { registerWslMoveMainRewriteStores } from './wsl-move-main-rewrite-stores'

const WINDOW_STEPS = ['ui-routing', 'session-globals', 'host-session-seed']
const text = (path: string, inSession: boolean): WslMoveUnsavedFile => ({
  worktreeId: 'repo-2::/w',
  fileKey: path,
  path,
  inSession
})

function fakeWindow() {
  const unsaved: WslMoveUnsavedFile[] = []
  const state = { locked: false, locks: 0, reloads: 0, saves: true, unsaved }
  const window: WslMoveReloadableWindow = {
    isDestroyed: () => false,
    reload: () => {
      state.reloads += 1
      state.locked = false
    },
    lockAndSave: async () => {
      state.locked = true
      state.locks += 1
      return { saved: state.saves, unsavedFiles: state.unsaved }
    },
    unsavedFiles: async () => state.unsaved,
    unlock: () => {
      state.locked = false
    },
    allowUnload: () => () => {},
    onLoadedOrGone: (listener) => {
      setImmediate(() => setImmediate(listener))
      return () => {}
    }
  }
  return { state, window }
}

let root: string
let store: Store
let main: ReturnType<typeof fakeWindow>
let second: ReturnType<typeof fakeWindow>

const pass = async (): Promise<void> => {
  await runWslMoveDesktopRewritePass({ userDataPath: root, warn: () => {} })
  await expect.poll(isWslMoveWindowWriteHeld).toBe(false)
}
const journal = () => {
  const [{ phase, rewrittenStores }] = listWslMoveCutovers(root)
  return { phase, rewrittenStores }
}
const seen = () => [main.state, second.state].map(({ locked, reloads }) => ({ locked, reloads }))

const both = (state: { locked: boolean; reloads: number }) => [state, state]

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'wsl-move-late-'))
  testState.dir = root
  store = await createStore()
  main = fakeWindow()
  second = fakeWindow()
  setWslMoveReloadableWindows(() => [main.window, second.window])
  let failures = 1
  initializeWslMoveDesktopRewriteStores(() => {
    registerWslMoveMainRewriteStores({
      getUI: () => store.getUI(),
      updateUI: (updates) => store.updateUI(updates),
      getWorkspaceSession: (hostId) => store.getWorkspaceSession(hostId),
      patchWorkspaceSession: (...args) => store.patchWorkspaceSession(...args),
      setWorkspaceSession: (...args) => store.setWorkspaceSession(...args),
      flushPendingOrThrowAsync: async () => {
        if (failures-- > 0) {
          throw new Error('disk full')
        }
        await store.flushPendingOrThrowAsync()
      }
    })
    registerWslMoveLocalAutomationsStore(store, root)
  })
  seedWslMoveCutover(root, wslMoveCutoverFixture('m1', 'destination-committed'))
})
afterEach(() => {
  settleWslMoveWindowWriteHoldForCommit('m1', false)
  setWslMoveReloadableWindows(() => [])
  resetWslMoveDesktopRewriteStoresForTests()
  closeTestStores()
  rmSync(root, { recursive: true, force: true })
})

it.each([
  ['an edited diff', { unsaved: [text('a.ts', false)] }, 0],
  ['a failed save', { saves: false }, 1],
  ['a draft the store did not keep', { unsaved: [text('b.md', true)] }, 1]
])('waits for %s in any window, and only with the window steps', async (_what, problem, locks) => {
  await pass()
  expect(journal()).toEqual({ phase: 'destination-committed', rewrittenStores: [] })
  expect(seen()).toEqual(both({ locked: false, reloads: 1 }))
  const { locks: before } = second.state

  Object.assign(second.state, problem)
  await pass()
  expect(seen()).toEqual(both({ locked: false, reloads: 1 }))
  expect(second.state.locks - before).toBe(locks)
  expect(journal()).toEqual({
    phase: 'destination-committed',
    rewrittenStores: ['local-automations']
  })

  Object.assign(second.state, { saves: true, unsaved: [] })
  await pass()
  expect(seen()).toEqual(both({ locked: false, reloads: 2 }))
  expect(journal()).toEqual({
    phase: 'client-rewritten',
    rewrittenStores: ['local-automations', ...WINDOW_STEPS]
  })
})

it('leaves windows locked for another commit alone, and goes on in the pass of its own', async () => {
  await pass()
  await lockWslMoveWindowsForCommit('m2')
  await runWslMoveDesktopRewritePass({ userDataPath: root })
  expect(journal().rewrittenStores).toEqual(['local-automations'])
  expect(seen()).toEqual(both({ locked: true, reloads: 1 }))
  settleWslMoveWindowWriteHoldForCommit('m2', false)

  await lockWslMoveWindowsForCommit('m1')
  holdWslMoveWindowWritesForCommit('m1')
  await runWslMoveDesktopRewritePass({ userDataPath: root })
  settleWslMoveWindowWriteHoldForCommit('m1', true)
  await expect.poll(isWslMoveWindowWriteHeld).toBe(false)
  expect(journal().phase).toBe('client-rewritten')
  expect(seen()).toEqual(both({ locked: false, reloads: 2 }))
})
