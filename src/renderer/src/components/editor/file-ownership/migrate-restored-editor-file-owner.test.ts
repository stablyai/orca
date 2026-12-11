// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { buildOwnedEditorFileId } from '@/store/slices/editor/file-ids/editor-file-ids'
import { findWorkspaceFileRoute } from '@/lib/files/access/runtime-workspace-file-route'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '@/store/slices/tabs/tabs-drawn-from-main.test-fixture'
import { migrateRestoredEditorFileOwner } from './migrate-restored-editor-file-owner'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeRpcClientWithLayoutApply(await importOriginal())
)
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await importOriginal())
)

const PATH = '/repo/a.ts'
const MOVED = buildOwnedEditorFileId(PATH, 'wt-1', null)

/** `a` is wt-1's restored tab; `b` shows the same file from wt-2, on one shared record. */
function view(id: string, worktreeId: string, patch: Partial<OpenFile> = {}): OpenFile {
  return {
    id,
    filePath: PATH,
    relativePath: 'a.ts',
    worktreeId,
    language: 'typescript',
    isDirty: false,
    mode: 'edit',
    lastKnownDiskSignature: 'sig-base',
    ...patch
  }
}

const state = () => useAppStore.getState()
const file = (id: string) => state().openFiles.find((entry) => entry.id === id)
const recordOf = (id: string) => state().editorBuffers[state().editorBufferIdOf[id]!]

function migrateA() {
  const route = findWorkspaceFileRoute(state(), 'local', PATH)
  expect(route?.worktreeId).toBe('wt-1')
  return migrateRestoredEditorFileOwner('a', route!, null)
}

let main: TabsDrawnFromMain

beforeEach(async () => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({
    worktreesByRepo: {
      'repo-1': [
        makeWorktree({ id: 'wt-1', repoId: 'repo-1', path: '/repo', hostId: 'local' }),
        makeWorktree({ id: 'wt-2', repoId: 'repo-1', path: '/other', hostId: 'local' })
      ]
    }
  })
  main = await drawTabsFromMain(useAppStore)
})

afterEach(() => main.close())

describe.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
  're-owning a restored file shared with another workspace',
  () => {
    it('leaves the other workspace view able to save', async () => {
      useAppStore.setState({ openFiles: [view('a', 'wt-1'), view('b', 'wt-2')] })
      expect(state().editorBufferIdOf.a).toBe(state().editorBufferIdOf.b)

      expect(await migrateA()).toEqual({ ok: true, fileId: MOVED })

      expect(file(MOVED)).toBeDefined()
      expect(file('b')?.pendingOwnerMigration).toBeUndefined()
      expect(recordOf('b')?.pendingOwnerMigration).toBeUndefined()
      expect(recordOf(MOVED)?.pendingOwnerMigration).toBeUndefined()
    })

    it('keeps one shared draft across both views', async () => {
      useAppStore.setState({
        openFiles: [view('a', 'wt-1', { isDirty: true }), view('b', 'wt-2', { isDirty: true })],
        editorDrafts: { a: 'unsaved', b: 'unsaved' }
      })

      expect((await migrateA()).ok).toBe(true)
      await Promise.resolve()

      expect(state().editorDrafts[MOVED]).toBe('unsaved')
      expect(state().editorDrafts.b).toBe('unsaved')
      expect(state().editorBufferIdOf[MOVED]).toBe(state().editorBufferIdOf.b)
      expect(file('b')?.pendingOwnerMigration).toBeUndefined()
    })
  }
)

describe.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)('concurrent re-owns of one file', () => {
  it('share one migration instead of the second reading as stale', async () => {
    useAppStore.setState({ openFiles: [view('a', 'wt-1')] })

    const [first, second] = await Promise.all([migrateA(), migrateA()])

    expect(first).toEqual({ ok: true, fileId: MOVED })
    expect(second).toEqual(first)
  })
})
