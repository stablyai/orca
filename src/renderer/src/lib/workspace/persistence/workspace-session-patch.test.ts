import { describe, expect, it, vi } from 'vitest'
import { createTestStore, seedStore } from '@/store/testing/app-store-test-fixture'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'
import {
  buildEditorSessionData,
  type SessionRelevantField,
  type WorkspaceSessionSnapshot
} from './workspace-session'
import { buildWorkspaceSessionPatch } from './workspace-session-patch'

vi.mock('../../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

type EditorOutputKey = keyof Pick<
  WorkspaceSessionState,
  | 'openFilesByWorktree'
  | 'activeFileIdByWorktree'
  | 'activeTabTypeByWorktree'
  | 'markdownFrontmatterVisible'
>

const EDITOR_OUTPUT_KEYS: readonly EditorOutputKey[] = [
  'openFilesByWorktree',
  'activeFileIdByWorktree',
  'activeTabTypeByWorktree',
  'markdownFrontmatterVisible'
]

function editorOutputFor(snapshot: WorkspaceSessionSnapshot) {
  return buildEditorSessionData(
    snapshot.openFiles,
    snapshot.editorDrafts,
    snapshot.markdownFrontmatterVisible,
    snapshot.activeFileIdByWorktree,
    snapshot.activeTabTypeByWorktree,
    snapshot.strandedEditorDrafts
  )
}

describe('buildWorkspaceSessionPatch switch-on editor save-field rule', () => {
  it('emits every editor session output field that changed for every single editor input mutation', () => {
    const wt1 = `${TEST_REPO.id}::/wt-1`
    const wt2 = `${TEST_REPO.id}::/wt-2`
    const file1: OpenFile = {
      id: 'file-1',
      filePath: '/wt-1/notes.md',
      relativePath: 'notes.md',
      worktreeId: wt1,
      language: 'markdown',
      mode: 'edit',
      isDirty: true,
      lastKnownDiskSignature: 'sig-1'
    }
    const file2: OpenFile = {
      id: 'file-2',
      filePath: '/wt-1/readme.md',
      relativePath: 'readme.md',
      worktreeId: wt1,
      language: 'markdown',
      mode: 'edit',
      isDirty: false
    }

    const store = createTestStore()
    seedStore(store, {
      openFiles: [file1, file2],
      editorDrafts: { 'file-1': 'draft v1' },
      strandedEditorDrafts: {
        [wt2]: [
          {
            filePath: '/wt-2/offline.ts',
            relativePath: 'offline.ts',
            worktreeId: wt2,
            language: 'typescript',
            dirtyDraftContent: 'stranded v1'
          }
        ]
      },
      markdownFrontmatterVisible: { 'file-1': false },
      activeFileIdByWorktree: { [wt1]: 'file-1' },
      activeTabTypeByWorktree: { [wt1]: 'editor', [wt2]: 'terminal' }
    })

    const base: WorkspaceSessionSnapshot = store.getState()
    const prevFull = editorOutputFor(base)

    const mutations: readonly {
      field: SessionRelevantField
      next: WorkspaceSessionSnapshot
    }[] = [
      {
        field: 'openFiles',
        next: { ...base, openFiles: [file2] }
      },
      {
        field: 'editorDrafts',
        next: { ...base, editorDrafts: { 'file-1': 'draft v2' } }
      },
      {
        field: 'strandedEditorDrafts',
        next: {
          ...base,
          strandedEditorDrafts: {
            [wt2]: [
              {
                filePath: '/wt-2/offline.ts',
                relativePath: 'offline.ts',
                worktreeId: wt2,
                language: 'typescript',
                dirtyDraftContent: 'stranded v2'
              }
            ]
          }
        }
      },
      {
        field: 'activeFileIdByWorktree',
        next: { ...base, activeFileIdByWorktree: { [wt1]: null } }
      },
      {
        field: 'activeTabTypeByWorktree',
        next: {
          ...base,
          activeTabTypeByWorktree: { [wt1]: 'editor', [wt2]: 'browser' }
        }
      },
      {
        field: 'markdownFrontmatterVisible',
        next: {
          ...base,
          markdownFrontmatterVisible: { 'file-1': false, 'file-2': false }
        }
      }
    ]

    for (const { field, next } of mutations) {
      const nextFull = editorOutputFor(next)
      const patch = buildWorkspaceSessionPatch(next, [field])
      const changedOutputs = EDITOR_OUTPUT_KEYS.filter(
        (key) => JSON.stringify(prevFull[key]) !== JSON.stringify(nextFull[key])
      )
      expect(
        changedOutputs.length,
        `${field} mutation must change at least one output`
      ).toBeGreaterThan(0)
      for (const key of changedOutputs) {
        expect(key in patch, `${field} mutation must include ${key} in patch`).toBe(true)
        expect(patch[key], `${field} mutation must match full output for ${key}`).toEqual(
          nextFull[key]
        )
      }
      const merged = {
        ...prevFull,
        ...(patch.openFilesByWorktree !== undefined
          ? { openFilesByWorktree: patch.openFilesByWorktree }
          : {}),
        ...(patch.activeFileIdByWorktree !== undefined
          ? { activeFileIdByWorktree: patch.activeFileIdByWorktree }
          : {}),
        ...(patch.activeTabTypeByWorktree !== undefined
          ? { activeTabTypeByWorktree: patch.activeTabTypeByWorktree }
          : {}),
        ...(patch.markdownFrontmatterVisible !== undefined
          ? { markdownFrontmatterVisible: patch.markdownFrontmatterVisible }
          : {})
      }
      expect(merged, `${field} merged patch must equal full buildEditorSessionData`).toEqual(
        nextFull
      )
    }

    // Prove the switch-on selective filter is active (unrelated outputs are omitted).
    const tabTypeOnlyPatch = buildWorkspaceSessionPatch(
      { ...base, activeTabTypeByWorktree: { [wt1]: 'editor', [wt2]: 'browser' } },
      ['activeTabTypeByWorktree']
    )
    expect('openFilesByWorktree' in tabTypeOnlyPatch).toBe(false)
    expect('activeFileIdByWorktree' in tabTypeOnlyPatch).toBe(false)
    expect('markdownFrontmatterVisible' in tabTypeOnlyPatch).toBe(false)
  })
})
