import { afterEach, expect, it, vi } from 'vitest'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import {
  __clearNonUtf8AutosavePausesForTests,
  isAutosavePausedForNonUtf8File,
  pauseAutosaveForNonUtf8File
} from './editor-non-utf8-autosave-pause'

vi.mock('sonner', () => ({ toast: { warning: vi.fn() } }))

afterEach(() => __clearNonUtf8AutosavePausesForTests())

it('shares a non-UTF-8 pause across views of one host file but not the same path on another host', () => {
  const state = {
    worktreesByRepo: {
      local: [makeWorktree({ id: 'wt-1', repoId: 'local', path: '/repo', hostId: 'local' })],
      remote: [makeWorktree({ id: 'wt-2', repoId: 'remote', path: '/repo', hostId: 'ssh:dev' })]
    }
  }
  const view = (id: string, worktreeId: string) => ({ id, worktreeId, filePath: '/repo/file.ts' })
  pauseAutosaveForNonUtf8File(view('edit', 'wt-1'), state)

  expect(isAutosavePausedForNonUtf8File(view('diff', 'wt-1'), state)).toBe(true)
  expect(isAutosavePausedForNonUtf8File(view('ssh', 'wt-2'), state)).toBe(false)
})
