// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { findWorkspaceFileRoute } from '@/lib/files/access/runtime-workspace-file-route'
import { migrateRestoredEditorFileOwner } from './migrate-restored-editor-file-owner'

vi.mock('../../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: false
}))

const quiesce = vi.hoisted((): { deferred: PromiseWithResolvers<void> | null } => ({
  deferred: null
}))

vi.mock('../autosave/editor-autosave', () => ({
  requestEditorSaveQuiesce: vi.fn(() => {
    quiesce.deferred = Promise.withResolvers<void>()
    return quiesce.deferred.promise
  })
}))

const PATH = '/repo/a.ts'

function view(id: string, worktreeId: string): OpenFile {
  return {
    id,
    filePath: PATH,
    relativePath: 'a.ts',
    worktreeId,
    language: 'typescript',
    isDirty: false,
    mode: 'edit',
    lastKnownDiskSignature: 'sig-base'
  }
}

beforeEach(() => {
  expect(ORCA_LAYOUT_OWNER_IS_MAIN).toBe(false)
  quiesce.deferred = null
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({
    worktreesByRepo: {
      'repo-1': [
        makeWorktree({ id: 'wt-1', repoId: 'repo-1', path: '/repo', hostId: 'local' }),
        makeWorktree({ id: 'wt-2', repoId: 'repo-1', path: '/other', hostId: 'local' })
      ]
    },
    openFiles: [view('a', 'wt-1')]
  })
})

afterEach(() => {
  quiesce.deferred?.resolve()
})

describe('switch-off parity: migrate-restored-editor-file-owner', () => {
  it('returns stale for concurrent migration targeting a different route with switch off', async () => {
    const state = useAppStore.getState()
    const routeA = findWorkspaceFileRoute(state, 'local', PATH)!
    expect(routeA.worktreeId).toBe('wt-1')

    const routeB = {
      ...routeA,
      worktreeId: 'wt-2',
      relativePath: 'different/a.ts'
    }

    const firstPromise = migrateRestoredEditorFileOwner('a', routeA, null)
    const secondPromise = migrateRestoredEditorFileOwner('a', routeB, 'env-other')

    quiesce.deferred!.resolve()
    const [first, second] = await Promise.all([firstPromise, secondPromise])

    expect(first.ok).toBe(true)
    expect(second).toEqual({ ok: false, reason: 'stale' })
  })
})
