// A committed move whose window steps failed tries them again later, over windows the user types in.
import { EventEmitter } from 'node:events'
import { cpSync, mkdtempSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ipcMain, type WebContents } from 'electron'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  WSL_MOVE_TYPING_LOCK_RESPONSE_CHANNEL,
  type WslMoveTypingLockRequest,
  type WslMoveUnsavedFile
} from '#shared/wsl-move/wsl-move-typing-lock'
import { ORCAD_MIGRATION_DORMANT_STATE_VERSION } from '#shared/orcad-migration/orcad-migration-dormant-state-validation'
import { getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { wslMoveReloadableWindow } from '../../../ipc/wsl/wsl-move-reloadable-window'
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
  setWslMoveReloadLanding,
  settleWslMoveWindowWriteHoldForCommit,
  unlockWslMoveWindows
} from '../quiescence/wsl-move-window-write-hold'
import { runWslMoveDesktopRewritePass } from './wsl-move-desktop-rewrite'
import {
  initializeWslMoveDesktopRewriteStores,
  resetWslMoveDesktopRewriteStoresForTests
} from './wsl-move-desktop-rewrite-stores'
import { registerWslMoveLocalAutomationsStore } from './wsl-move-local-automations-rewrite'
import {
  setWslMoveWindowFlush,
  registerWslMoveMainRewriteStores
} from './wsl-move-main-rewrite-stores'

vi.mock('electron', async () => ({
  ipcMain: new (await import('node:events')).EventEmitter()
}))

const WINDOW_STEPS = ['ui-routing', 'session-globals', 'host-session-seed']
const text = (path: string, inSession: boolean): WslMoveUnsavedFile => ({
  worktreeId: 'repo-2::/w',
  fileKey: path,
  path,
  inSession,
  ...(inSession ? { text: 'typed' } : {})
})

/** The page's side of the lock, behind the real window adapter and relay. */
function fakeWindow() {
  const unsaved: WslMoveUnsavedFile[] = []
  const state = { locked: false, locks: 0, reloads: 0, saves: true, loading: false, unsaved }
  const answer = (request: WslMoveTypingLockRequest): void => {
    if (request.phase === 'unlock') {
      state.locked = false
      return
    }
    const locks = request.phase === 'lock'
    state.locks += Number(locks)
    state.locked ||= locks
    const saved = !locks || state.saves
    const { requestId } = request
    // A look sends no text the lock's own save stores.
    const looked = state.unsaved.map((file) => ({ ...file, text: undefined }))
    queueMicrotask(() =>
      ipcMain.emit(
        WSL_MOVE_TYPING_LOCK_RESPONSE_CHANNEL,
        { sender: contents },
        { requestId, saved, unsavedFiles: locks ? state.unsaved : looked }
      )
    )
  }
  const load = (): void => {
    state.locked = false
    contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
    setImmediate(() => contents.emit('did-finish-load'))
  }
  const page = {
    isDestroyed: () => false,
    isCrashed: () => false,
    isLoadingMainFrame: () => state.loading,
    send: (_channel: string, request: WslMoveTypingLockRequest) => answer(request),
    reload: () => {
      state.reloads += 1
      load()
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the adapter and relay use only these.
  const contents = Object.assign(new EventEmitter(), page) as unknown as WebContents
  return { state, contents, load }
}

let root: string
let store: Store
let main: ReturnType<typeof fakeWindow>
let second: ReturnType<typeof fakeWindow>
let open: ReturnType<typeof fakeWindow>[]
let onFlush: () => Promise<void>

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

const registerSteps = (): void => {
  initializeWslMoveDesktopRewriteStores(() => {
    registerWslMoveMainRewriteStores({
      getUI: () => store.getUI(),
      updateUI: (updates) => store.updateUI(updates),
      getWorkspaceSession: (hostId) => store.getWorkspaceSession(hostId),
      parts: {
        sessionSnapshots: {
          patchWorkspaceSession: (...args) =>
            store.parts.sessionSnapshots.patchWorkspaceSession(...args),
          setWorkspaceSession: (...args) =>
            store.parts.sessionSnapshots.setWorkspaceSession(...args)
        }
      },
      flushPendingOrThrowAsync: async () => {
        await onFlush()
        await store.flushPendingOrThrowAsync()
      }
    })
    registerWslMoveLocalAutomationsStore(store, root)
  })
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'wsl-move-late-'))
  testState.dir = root
  store = await createStore()
  main = fakeWindow()
  second = fakeWindow()
  open = [main, second]
  // As in the app: every call wraps the windows anew.
  setWslMoveReloadableWindows(() =>
    open.map(({ contents }) => wslMoveReloadableWindow(contents, ipcMain))
  )
  onFlush = async () => {
    onFlush = async () => {}
    throw new Error('disk full')
  }
  registerSteps()
  seedWslMoveCutover(root, wslMoveCutoverFixture('m1', 'destination-committed'))
})
afterEach(async () => {
  settleWslMoveWindowWriteHoldForCommit('m1', false)
  setWslMoveWindowFlush()
  setWslMoveReloadableWindows(() => [])
  setWslMoveReloadLanding(() => {})
  resetWslMoveDesktopRewriteStoresForTests()
  await closeTestStores()
  rmSync(root, { recursive: true, force: true })
})

it('does not record a window rewrite until the desktop can reload stale pages after a crash', async () => {
  const answer = Promise.withResolvers<void>()
  const waiting = Promise.withResolvers<void>()
  setWslMoveWindowFlush(async () => {
    await store.flushPendingOrThrowAsync({ drainToStableGeneration: false, trackedOnly: true })
    waiting.resolve()
    await answer.promise
  })
  const running = pass()
  await waiting.promise
  expect(journal().rewrittenStores).toEqual([])
  answer.reject(new Error('desktop disconnected'))
  await running
  expect(journal().rewrittenStores).toEqual(['local-automations'])
  setWslMoveWindowFlush()
  onFlush = async () => {}
  await pass()
  expect(journal().phase).toBe('client-rewritten')
})

it.each([
  ['an edited diff', { unsaved: [text('a.ts', false)] }, 0],
  ['a failed save', { saves: false }, 1],
  ['a draft the store did not keep', { unsaved: [text('b.md', true)] }, 1],
  ['a page still loading', { loading: true }, 0]
])('waits for %s in any window, and only with the window steps', async (_what, problem, locks) => {
  await pass()
  expect(journal()).toEqual({
    phase: 'destination-committed',
    rewrittenStores: ['local-automations']
  })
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

  Object.assign(second.state, { saves: true, unsaved: [], loading: false })
  await pass()
  expect(seen()).toEqual(both({ locked: false, reloads: 2 }))
  expect(journal()).toEqual({
    phase: 'client-rewritten',
    rewrittenStores: ['local-automations', ...WINDOW_STEPS]
  })
})

it.each([
  ['seeds the tabs again when Orca exits at', true],
  ['keeps a tab closed that the user closes after', false]
])('%s a failed flush', async (_what, exits) => {
  const worktreeId = 'repo-1::/home/dev/repo-1'
  const file = { filePath: '/home/dev/repo-1/a.ts', relativePath: 'a.ts', language: 'typescript' }
  const workspaceSession = {
    ...getDefaultWorkspaceSession(),
    openFilesByWorktree: { [worktreeId]: [{ ...file, worktreeId }] }
  }
  const scope = { repoIds: ['repo-1'] }
  const dormantState = {
    version: ORCAD_MIGRATION_DORMANT_STATE_VERSION,
    worktreeMeta: [],
    worktreeLineage: [],
    workspaceLineage: [],
    sparsePresets: [],
    retiredWorktreeNames: [],
    retiredWorktreeNamespaces: [],
    workspaceSession
  }
  seedWslMoveCutover(
    root,
    wslMoveCutoverFixture('m2', 'destination-committed', {}, scope, dormantState, 'Debian')
  )
  const m2 = () => listWslMoveCutovers(root).find(({ migrationId }) => migrationId === 'm2')
  const seeded = () => m2()?.seededHostWorkspaceIds ?? []
  const hostId = toRuntimeExecutionHostId(m2()?.destinationEnvironmentId ?? '')
  const tabs = () =>
    store.getWorkspaceSession(hostId).openFilesByWorktree?.[worktreeId]?.map((t) => t.relativePath)
  const atExit = `${root}-at-exit`
  onFlush = async () => {
    onFlush = async () => {}
    cpSync(root, atExit, { recursive: true })
    throw new Error('disk full')
  }
  await pass()
  expect(tabs()).toEqual(['a.ts'])
  expect(seeded()).toEqual([])

  if (exits) {
    await closeTestStores()
    rmSync(root, { recursive: true })
    renameSync(atExit, root)
    resetWslMoveDesktopRewriteStoresForTests()
    store = await createStore()
    expect(tabs()).toBeUndefined()
    registerSteps()
  } else {
    rmSync(atExit, { recursive: true })
    store.parts.sessionSnapshots.setWorkspaceSession(getDefaultWorkspaceSession(), hostId)
  }
  await pass()
  expect(tabs()).toEqual(exits ? ['a.ts'] : undefined)
  expect(seeded()).toEqual([worktreeId])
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

it('reloads only pages it locked: not one opened or replaced since the rewrite', async () => {
  const opened = fakeWindow()
  const replacedLast = fakeWindow()
  open.push(replacedLast)
  onFlush = async () => {
    open.push(opened)
    second.load()
    // What a give-back that stops here does.
    unlockWslMoveWindows()
    expect(main.state.locked).toBe(true)
  }
  let lockedUntilReload = false
  setWslMoveReloadLanding(() =>
    queueMicrotask(() => {
      replacedLast.load()
      unlockWslMoveWindows()
      lockedUntilReload = main.state.locked && main.state.reloads === 0
    })
  )
  await pass()
  expect(lockedUntilReload).toBe(true)
  expect(open.map(({ state }) => state.reloads)).toEqual([1, 0, 0, 0])
  expect(journal().phase).toBe('client-rewritten')
})

it.each([
  ['opens', () => open.push(fakeWindow())],
  ['gets a new page', () => second.load()],
  ['is given its input back by a give-back that stops', () => unlockWslMoveWindows()]
])('rewrites and reloads nothing when a window %s before the last check', async (_what, change) => {
  onFlush = async () => {}
  const { send } = main.contents
  main.contents.send = (channel, request) => {
    if (request.phase === 'lock') {
      // The second window has answered by now.
      setImmediate(() => {
        change()
        send(channel, request)
      })
    } else {
      send(channel, request)
    }
  }
  await pass()
  expect(open.map(({ state }) => state.reloads)).toEqual(open.map(() => 0))
  expect(journal().rewrittenStores).toEqual(['local-automations'])
  expect(second.state.locked).toBe(false)
})
