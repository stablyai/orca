// Text typed while a project moves, through the real session handlers, unload checkpoint and Store.
import { mkdtempSync, rmSync } from 'node:fs'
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
import { wslMoveCutoverFixture } from '../../__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { seedWslMoveCutover } from '../../__fixtures__/wsl-mover/wsl-move-journal-seeding'
import type { Store } from '../../loading-store/store'
import { closeTestStores, createStore, testState } from '../../persistence-test-harness'
import { loadWslMoveFence } from '../quiescence/wsl-move-scope-guard'
import {
  holdWslMoveWindowWritesForCommit,
  setWslMoveReloadableWindows,
  settleWslMoveWindowWriteHoldForCommit
} from '../quiescence/wsl-move-window-write-hold'

const MOVING = 'repo-1::/home/dev/repo-1'
const STAYING = 'repo-2::/home/dev/repo-2'
let store: Store
let root: string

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
            .map((row) => [editorFileKey(row), { dirtyDraftContent: row.dirtyDraftContent }])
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
  root = mkdtempSync(join(tmpdir(), 'wsl-move-typed-'))
  testState.dir = root
  store = await createStore()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a window save reads no other runtime part here.
  registerSessionHandlers(store, {} as OrcaRuntimeService, ipcMain)
  setWslMoveReloadableWindows(() => [
    {
      isDestroyed: () => false,
      reload: () => {},
      lockAndSave: async () => ({ saved: true, unsavedFiles: [] }),
      unlock: () => {},
      allowUnload: () => () => {},
      onLoadedOrGone: () => () => {}
    }
  ])
  store.setWorkspaceSession(
    session(file(MOVING, 'a.md', 'old'), file(MOVING, 'b.md'), file(STAYING, 'c.md', 'old'))
  )
})
afterEach(() => {
  settleWslMoveWindowWriteHoldForCommit('m1', false)
  loadWslMoveFence(join(root, 'none'))
  closeTestStores()
  rmSync(root, { recursive: true, force: true })
})

function startCopying(): void {
  loadWslMoveFence(root)
  seedWslMoveCutover(root, wslMoveCutoverFixture('m1', 'quiesced', {}, { repoIds: ['repo-1'] }))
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
        state: getDefaultWorkspaceSession(),
        view: viewOf(file(MOVING, 'a.md', 'new'), file(STAYING, 'c.md', 'new'))
      }
    ],
    ui: {}
  })
  expect(draftsOf(MOVING)).toEqual({ 'a.md': 'new', 'b.md': undefined })
  expect(draftsOf(STAYING)).toEqual({ 'c.md': 'new' })
})
