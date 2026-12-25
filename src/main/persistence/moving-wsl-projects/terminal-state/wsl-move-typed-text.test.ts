// Text typed while a project moves, through the real session handlers, unload checkpoint and Store.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
vi.mock('electron', async (original) => ({
  ...(await original<object>()),
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
      handlers.set(channel, handler)
  }
}))

import { ipcMain } from 'electron'
import { registerSessionHandlers } from '../../../ipc/session'
import { createRendererShutdownCheckpointService } from '../../../core-desktop/renderer-shutdown-checkpoint-service'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type {
  PersistedOpenFile,
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../../../shared/workspace-session/workspace-session-state-types'
import { editorFileKey } from '../../../../shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import { pickStoredFields } from '../../../../shared/workspace-layout/persistence/stored-record-fields'
import { EDITOR_DRAFT_FIELDS } from '../../../../shared/workspace-layout/persistence/workspace-layout-beside'
import { windowViewRecordOf } from '../../../../shared/workspace-layout/persistence/window-view-record'
import type { WslMoveCutover } from '../../../../shared/wsl-move/wsl-move-cutover'
import { wslMoveCutoverFixture } from '../../__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { seedWslMoveCutover } from '../../__fixtures__/wsl-mover/wsl-move-journal-seeding'
import type { Store } from '../../loading-store/store'
import { closeTestStores, createStore, testState } from '../../persistence-test-harness'
import { writeWslMoveCutover } from '../cutover-recovery/wsl-move-cutover-journal'
import { releaseWslMovesForNewHost } from '../cutover-recovery/wsl-move-new-host-release'
import {
  runWslMoveDesktopRewritePass,
  setWslMoveSavedTextKeeper
} from '../desktop-state/wsl-move-desktop-rewrite'
import {
  keepWslMoveUnsavedEdits,
  readKeptWslMoveUnsavedEdits
} from '../desktop-state/wsl-move-unsaved-edits'
import { REMOTE_SERVER_DESKTOP_OVERLAY_FILE_NAME } from '../../../runtime/workspace-layout/remote-server-desktop-overlay-store'
import { RemoteServerPureClientPartitions } from '../../../runtime/workspace-layout/remote-server-pure-client-partitions'
import {
  registerWslMoveDesktopRewriteStore,
  resetWslMoveDesktopRewriteStoresForTests
} from '../desktop-state/wsl-move-desktop-rewrite-stores'
import { loadWslMoveFence } from '../quiescence/wsl-move-scope-guard'
import {
  holdWslMoveWindowWritesForCommit,
  lockWslMoveWindows,
  reloadWslMoveWindowsNow,
  setWslMoveReloadableWindows,
  settleWslMoveWindowWriteHoldForCommit,
  unlockWslMoveWindows
} from '../quiescence/wsl-move-window-write-hold'

const MOVING = 'repo-1::/home/dev/repo-1'
const STAYING = 'repo-2::/home/dev/repo-2'
const NOTHING_UNSAVED = { saved: true, unsavedFiles: [] }
let store: Store
let root: string
let onLock: () => void

const file = (worktreeId: string, name: string, draft?: string): PersistedOpenFile => ({
  filePath: `${worktreeId.split('::')[1]}/${name}`,
  relativePath: name,
  worktreeId,
  language: 'markdown',
  ...(draft === undefined ? {} : { dirtyDraftContent: draft })
})
const session = (...files: PersistedOpenFile[]): WorkspaceSessionState => ({
  ...getDefaultWorkspaceSession(),
  openFilesByWorktree: Object.fromEntries(
    files.map(({ worktreeId }) => [
      worktreeId,
      files.filter((entry) => entry.worktreeId === worktreeId)
    ])
  )
})
/** A window's save, as it sends unsaved text: one map per workspace, whole. */
const viewOf = (...files: PersistedOpenFile[]) => {
  const byWorkspace = Object.entries(session(...files).openFilesByWorktree ?? {})
  return {
    workspaces: byWorkspace.map(([worktreeId]) => worktreeId),
    editorDrafts: Object.fromEntries(
      byWorkspace.map(([worktreeId, rows]) => [
        worktreeId,
        Object.fromEntries(
          rows
            .filter((row) => row.dirtyDraftContent !== undefined)
            .map((row) => [editorFileKey(row), pickStoredFields(row, EDITOR_DRAFT_FIELDS)])
        )
      ])
    )
  }
}
const saveFromWindow = (patch: WorkspaceSessionPatch, ...files: PersistedOpenFile[]) =>
  handlers.get('session:patch')?.({ sender: { id: 1 } }, patch, null, viewOf(...files))
const draftsOf = (worktreeId: string) =>
  Object.fromEntries(
    (store.getWorkspaceSession().openFilesByWorktree?.[worktreeId] ?? []).map((entry) => [
      entry.relativePath,
      entry.dirtyDraftContent
    ])
  )

beforeEach(async () => {
  onLock = () => {}
  root = mkdtempSync(join(tmpdir(), 'wsl-move-typed-'))
  testState.dir = root
  store = await createStore()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a window save reads no other runtime part here.
  registerSessionHandlers(store, {} as OrcaRuntimeService, ipcMain)
  setWslMoveReloadableWindows(() => [
    {
      isDestroyed: () => false,
      reload: () => {},
      lockAndSave: async () => {
        onLock()
        return NOTHING_UNSAVED
      },
      unsavedFiles: async () => [],
      unlock: () => {},
      allowUnload: () => () => {},
      onLoadedOrGone: (listener) => {
        queueMicrotask(listener)
        return () => {}
      }
    }
  ])
  store.setWorkspaceSession(
    session(file(MOVING, 'a.md', 'old'), file(MOVING, 'b.md'), file(STAYING, 'c.md', 'old'))
  )
})
afterEach(() => {
  settleWslMoveWindowWriteHoldForCommit('m1', false)
  resetWslMoveDesktopRewriteStoresForTests()
  loadWslMoveFence(join(root, 'none'))
  closeTestStores()
  rmSync(root, { recursive: true, force: true })
})

function seedMove(phase: WslMoveCutover['phase'], extra: Partial<WslMoveCutover> = {}): void {
  loadWslMoveFence(root)
  seedWslMoveCutover(root, wslMoveCutoverFixture('m1', phase, extra, { repoIds: ['repo-1'] }))
}
const startCopying = () => seedMove('quiesced')

/** The full save of a page loaded after the move: it has the project's chats, and none of its files. */
function saveChatsOnlyPage(): void {
  const copy: WorkspaceSessionState = {
    ...session(file(STAYING, 'c.md', 'new')),
    unifiedTabs: {
      [MOVING]: [
        {
          id: 'chat',
          entityId: 'chat',
          groupId: 'g',
          worktreeId: MOVING,
          contentType: 'agent-session',
          label: 'chat',
          customLabel: null,
          color: null,
          sortOrder: 0,
          createdAt: 0
        }
      ]
    },
    tabGroups: {
      [MOVING]: [{ id: 'g', worktreeId: MOVING, activeTabId: 'chat', tabOrder: ['chat'] }]
    }
  }
  const view = windowViewRecordOf('local', copy, null)
  expect(view.workspaces).toContain(MOVING)
  handlers.get('session:set')?.({ sender: { id: 1 } }, copy, null, { view })
}

it('keeps text typed while the move copies', () => {
  startCopying()
  saveFromWindow({}, file(MOVING, 'a.md', 'new'), file(MOVING, 'b.md', 'first'))
  expect(draftsOf(MOVING)).toEqual({ 'a.md': 'new', 'b.md': 'first' })
  saveFromWindow({}, file(STAYING, 'c.md', 'new'))
  expect(draftsOf(STAYING)).toEqual({ 'c.md': 'new' })
})

it('drops the old draft of a file saved while the move copies', () => {
  startCopying()
  saveFromWindow({}, file(MOVING, 'a.md'), file(MOVING, 'b.md'))
  expect(draftsOf(MOVING)).toEqual({ 'a.md': undefined, 'b.md': undefined })
})

it('keeps text typed after the commit request, but no other window state', () => {
  startCopying()
  holdWslMoveWindowWritesForCommit('m1')
  saveFromWindow(
    { activeWorktreeId: STAYING },
    file(MOVING, 'a.md', 'new'),
    file(STAYING, 'c.md', 'new')
  )
  expect(draftsOf(MOVING)).toEqual({ 'a.md': 'new', 'b.md': undefined })
  expect(draftsOf(STAYING)).toEqual({ 'c.md': 'new' })
  expect(store.getWorkspaceSession().activeWorktreeId).toBeNull()
})

it('keeps text the window hands over as it closes after the commit request', () => {
  startCopying()
  holdWslMoveWindowWritesForCommit('m1')
  createRendererShutdownCheckpointService(store).stage({
    sessions: [
      {
        state: { ...getDefaultWorkspaceSession(), activeWorktreeId: STAYING },
        view: viewOf(file(MOVING, 'a.md', 'new'), file(STAYING, 'c.md', 'new'))
      }
    ],
    ui: {}
  })
  expect(draftsOf(MOVING)).toEqual({ 'a.md': 'new', 'b.md': undefined })
  expect(draftsOf(STAYING)).toEqual({ 'c.md': 'new' })
  expect(store.getWorkspaceSession().activeWorktreeId).toBeNull()
})

it.each(['destination-committed', 'retained'] as const)(
  'keeps the text a %s move left when a page without its files saves',
  (phase) => {
    seedMove(phase)
    saveChatsOnlyPage()
    expect(draftsOf(MOVING)).toEqual({ 'a.md': 'old', 'b.md': undefined })
    expect(draftsOf(STAYING)).toEqual({ 'c.md': 'new' })
  }
)

it('never hands a file over as saved because a window saved without its text after the commit', () => {
  seedMove('destination-committed')
  saveFromWindow({}, file(MOVING, 'a.md'), file(MOVING, 'b.md'))
  writeWslMoveCutover(root, {
    ...wslMoveCutoverFixture('m1', 'destination-committed', {}, { repoIds: ['repo-1'] }),
    rewrittenStores: ['host-session-seed']
  })
  saveFromWindow({}, file(MOVING, 'a.md'), file(MOVING, 'b.md'))
  saveChatsOnlyPage()
  const handedOver = Object.values(readKeptWslMoveUnsavedEdits(store, root, 'm1') ?? {}).flat()
  expect(handedOver).toContainEqual(
    expect.objectContaining({ relativePath: 'a.md', dirtyDraftContent: 'old' })
  )
})

it('keeps the text and visit of a project given back from its old host', async () => {
  store.patchWorkspaceSession({ lastVisitedAtByWorktreeId: { [MOVING]: 5 } })
  seedMove('retained')
  onLock = saveChatsOnlyPage
  const release = await releaseWslMovesForNewHost(root, 'Ubuntu', {
    readHost: async () => ({
      environmentId: 'env',
      holding: { repoIds: [], folderWorkspaceIds: [], highestGeneration: 0, repos: [] }
    }),
    readRegistrations: async () => [{ id: 'new', distro: 'Ubuntu', version: 2 }],
    foldersPresent: async (_id, paths) => new Set(paths),
    adoptDistroGuid: async () => {},
    localRowKeys: () => new Set(['repo:repo-1']),
    lockWindow: async () => {
      await lockWslMoveWindows('give-back')
      return null
    },
    unlockWindow: unlockWslMoveWindows,
    reloadWindow: reloadWslMoveWindowsNow
  })
  expect(release.kind).toBe('released')
  expect(store.getWorkspaceSession().lastVisitedAtByWorktreeId).toMatchObject({ [MOVING]: 5 })
  expect(draftsOf(MOVING)).toEqual({ 'a.md': 'old', 'b.md': undefined })
  expect(draftsOf(STAYING)).toEqual({ 'c.md': 'new' })
})

it('takes the last text of a page from before the commit, ahead of a late rewrite', async () => {
  seedMove('destination-committed')
  onLock = () => saveFromWindow({}, file(MOVING, 'a.md', 'new'), file(MOVING, 'b.md', 'first'))
  let seeded: unknown
  registerWslMoveDesktopRewriteStore({
    id: 'host-session-seed',
    side: 'main',
    windowState: true,
    run: () => {
      seeded = draftsOf(MOVING)
    },
    flush: async () => {}
  })
  await runWslMoveDesktopRewritePass({ userDataPath: root })
  expect(seeded).toEqual({ 'a.md': 'new', 'b.md': 'first' })

  saveFromWindow({}, file(MOVING, 'a.md', 'too late'))
  expect(draftsOf(MOVING)).toEqual({ 'a.md': 'new', 'b.md': 'first' })
})

it('carries text typed after the commit request to the host in place of what the commit kept', async () => {
  const partitions = new RemoteServerPureClientPartitions()
  partitions.initialize(root, {})
  await partitions.ready()
  const keep = (cutover: WslMoveCutover) =>
    keepWslMoveUnsavedEdits(store, partitions.overlay, root, cutover)
  const cutover = wslMoveCutoverFixture('m1', 'destination-committed', {}, { repoIds: ['repo-1'] })
  loadWslMoveFence(root)
  seedWslMoveCutover(root, cutover)
  keep(cutover)
  const onDisk = () => readFileSync(join(root, REMOTE_SERVER_DESKTOP_OVERLAY_FILE_NAME), 'utf8')
  expect(onDisk()).toContain('"dirtyDraftContent":"old"')

  setWslMoveSavedTextKeeper(keep)
  onLock = () => saveFromWindow({}, file(MOVING, 'a.md', 'typed late'), file(MOVING, 'b.md'))
  let staged = ''
  registerWslMoveDesktopRewriteStore({
    id: 'host-session-seed',
    side: 'main',
    windowState: true,
    run: () => {
      staged = onDisk()
    },
    flush: async () => {}
  })
  await runWslMoveDesktopRewritePass({ userDataPath: root })
  setWslMoveSavedTextKeeper(() => {})
  partitions.dispose()

  expect(staged).toContain('"dirtyDraftContent":"typed late"')
  expect(staged).not.toContain('"dirtyDraftContent":"old"')
})

it('takes the other unsaved copies of a file along with its text', () => {
  startCopying()
  const other = file(MOVING, 'a.md', 'other copy')
  saveFromWindow({}, { ...file(MOVING, 'a.md', 'new'), strandedDrafts: [other] })
  expect(store.getWorkspaceSession().openFilesByWorktree?.[MOVING]?.[0]).toMatchObject({
    dirtyDraftContent: 'new',
    strandedDrafts: [{ dirtyDraftContent: 'other copy' }]
  })
})
