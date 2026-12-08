// @vitest-environment happy-dom

import { describe, expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import type { OpenFile } from '../types/open-file'
import { parseWorkspaceSessionSalvaging } from '../../../../../../shared/workspace-session/workspace-session-salvage'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../../shared/workspace-layout/layout-owner-switch'
import { buildWorkspaceSessionPayload } from '../../../../lib/workspace/persistence/workspace-session'
import { shouldDeleteUntouchedUntitledFile } from '../tabs/untitled-file-cleanup'

const WORKTREE_ID = 'repo::/repo'

function restart(file: OpenFile): OpenFile | undefined {
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a partial catalog with only the fields hydration validity reads.
    {
      repos: [{ id: 'repo', path: '/repo', kind: 'git', executionHostId: 'local' }],
      worktreesByRepo: {
        repo: [{ id: WORKTREE_ID, repoId: 'repo', path: '/repo', hostId: 'local', branch: '' }]
      },
      detectedWorktreesByRepo: {},
      folderWorkspaces: [],
      openFiles: [file]
    } as unknown as Partial<AppState>
  )
  const saved = buildWorkspaceSessionPayload(useAppStore.getState())
  const parsed = parseWorkspaceSessionSalvaging(JSON.parse(JSON.stringify(saved)))
  if (!parsed.ok) {
    throw new Error(parsed.error)
  }
  useAppStore.setState({ openFiles: [] })
  useAppStore.getState().hydrateEditorSession(parsed.value)
  return useAppStore.getState().openFiles.find((f) => f.filePath === file.filePath)
}

const untitled: OpenFile = {
  id: '/repo/untitled.md',
  filePath: '/repo/untitled.md',
  relativePath: 'untitled.md',
  worktreeId: WORKTREE_ID,
  language: 'markdown',
  mode: 'edit',
  isDirty: false,
  isUntitled: true
}

describe('an untitled note across a restart', () => {
  // Hydrating persisted isUntitled is gated on !ORCA_LAYOUT_OWNER_IS_MAIN in hydrated-editor-session-state.ts.
  it.skipIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
    'stays untitled, so close still deletes the empty placeholder and save asks for a name',
    () => {
      const restored = restart(untitled)

      expect(restored?.isUntitled).toBe(true)
      expect(shouldDeleteUntouchedUntitledFile(restored, false)).toBe(true)
    }
  )

  it.skipIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
    'keeps a note created with content from being deleted on close',
    () => {
      const restored = restart({ ...untitled, deleteUntouchedOnClose: false })

      expect(restored?.isUntitled).toBe(true)
      expect(restored?.deleteUntouchedOnClose).toBe(false)
      expect(shouldDeleteUntouchedUntitledFile(restored, false)).toBe(false)
    }
  )

  it('stays named after Keep name clears the flag', () => {
    useAppStore.setState({ openFiles: [{ ...untitled, deleteUntouchedOnClose: false }] })
    useAppStore.getState().clearUntitled(untitled.id)
    const restored = restart(useAppStore.getState().openFiles[0]!)

    expect(restored?.isUntitled).toBeUndefined()
    expect(restored?.deleteUntouchedOnClose).toBeUndefined()
  })

  it('leaves an ordinary file ordinary, as a session saved before the flags existed loads', () => {
    const restored = restart({ ...untitled, isUntitled: undefined })

    expect(restored).toBeDefined()
    expect(restored?.isUntitled).toBeUndefined()
    expect(shouldDeleteUntouchedUntitledFile(restored, false)).toBe(false)
  })
})
