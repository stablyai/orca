// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { useRef, useState } from 'react'
import { toast } from 'sonner'
import { afterEach, expect, it, vi } from 'vitest'
import { getOwnerChangedMessage } from '@/lib/editor/file-operations/editor-file-operation-provenance'
import { captureWorktreeOperationGenerationSnapshot } from '@/lib/workspace/ownership/worktree-operation-generation'
import { useAppStore } from '@/store'
import { makeOpenFile } from '@/store/slices/editor/types/open-file.test-fixture'
import { saveEditorsBeforeStage } from '../../../right-sidebar/source-control/commit/git-path-mutation-editor-hold'
import type { DiffSection } from '../../diff/sections/diff-section-types'
import { stubGuardedDisk } from '../../save/queue/editor-save-guarded-disk-fixture'
import { useCombinedDiffSectionSave } from './use-combined-diff-section-save'

const file = makeOpenFile({
  id: 'all-changes',
  worktreeId: 'worktree',
  filePath: '/repo',
  mode: 'diff'
})

function editedSection(assertCurrent: () => void): DiffSection {
  const context = {
    target: { kind: 'local' as const },
    worktreeId: file.worktreeId,
    worktreePath: '/repo',
    expectedExecutionHostId: 'local' as const
  }
  return {
    key: 'unstaged:edited.ts',
    path: 'edited.ts',
    status: 'modified',
    area: 'unstaged',
    originalContent: 'base\n',
    modifiedContent: 'typed, not saved\n',
    collapsed: false,
    loading: false,
    dirty: true,
    diffResult: {
      kind: 'text',
      originalContent: 'base\n',
      modifiedContent: 'on disk\n',
      originalIsBinary: false,
      modifiedIsBinary: false
    },
    operation: {
      file,
      provenance: {
        generation: captureWorktreeOperationGenerationSnapshot({
          executionHostId: 'local',
          runtimeEnvironmentId: null
        }),
        ownershipProjection: 'explicit'
      },
      context,
      mutationContext: () => context,
      assertAuthorityCurrent: assertCurrent,
      assertCurrent
    },
    largeDiffRenderLimit: null
  }
}

function renderSectionSave(assertCurrent: () => void) {
  return renderHook(() => {
    const [sections, setSections] = useState([editedSection(assertCurrent)])
    const sectionsRef = useRef(sections)
    sectionsRef.current = sections
    return {
      sections,
      ...useCombinedDiffSectionSave({ file, isVisible: true, sectionsRef, setSections })
    }
  })
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it.each([
  {
    failure: 'the write is refused',
    assertCurrent: () => {},
    message: 'Failed to save the file. Please try again.'
  },
  {
    failure: 'the SSH host reconnected since the section loaded',
    assertCurrent: () => {
      throw new Error(getOwnerChangedMessage())
    },
    message: getOwnerChangedMessage()
  }
])('reports the failure and keeps the edit when $failure', async ({ assertCurrent, message }) => {
  vi.stubGlobal('api', {
    fs: { writeFile: () => Promise.reject(new Error('EACCES: permission denied')) }
  })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const toastError = vi.spyOn(toast, 'error')
  const { result } = renderSectionSave(assertCurrent)

  await act(() => result.current.handleSectionSaveRef.current(0))

  expect(toastError).toHaveBeenCalledWith(message)
  expect(result.current.sections).toMatchObject([
    { modifiedContent: 'typed, not saved\n', dirty: true }
  ])
})

// Data loss: the commit kept a change that was just undone in "View all".
it.each([
  { onDisk: 'on disk\n', staged: 'typed, not saved\n', refusal: null },
  { onDisk: 'by an agent\n', staged: null, refusal: /changed on disk/ }
])('lets Stage read what the section shows, or stops it: $onDisk', async (row) => {
  const disk = stubGuardedDisk({ '/repo/edited.ts': row.onDisk })
  useAppStore.setState({
    gitStatusByWorktree: {
      [file.worktreeId]: [{ path: 'edited.ts', status: 'modified', area: 'unstaged' }]
    }
  })
  const { result } = renderSectionSave(() => {})

  const stage = act(() =>
    saveEditorsBeforeStage(
      { worktreeId: file.worktreeId, worktreePath: '/repo', repoTarget: { kind: 'local' } },
      ['edited.ts']
    )
  )

  await (row.refusal ? expect(stage).rejects.toThrow(row.refusal) : stage)
  expect(disk.files.get('/repo/edited.ts')).toBe(row.staged ?? row.onDisk)
  expect(result.current.sections).toMatchObject([
    { modifiedContent: 'typed, not saved\n', dirty: row.staged === null }
  ])
})
