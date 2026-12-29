// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { useRef, useState } from 'react'
import { toast } from 'sonner'
import { afterEach, expect, it, vi } from 'vitest'
import {
  getOwnerChangedMessage,
  type EditorFileOperationProvenance
} from '@/lib/editor/file-operations/editor-file-operation-provenance'
import {
  ConfirmationDialogContext,
  type ConfirmationDialogContextValue
} from '@/lib/confirmation/confirmation-dialog-context'
import { captureWorktreeOperationGenerationSnapshot } from '@/lib/workspace/ownership/worktree-operation-generation'
import { acquireEditorFileOperation } from '@/lib/editor/file-operations/editor-file-operation-owner'
import {
  advanceRuntimeEnvironmentConnectionGeneration,
  clearRuntimeEnvironmentConnectionGenerations,
  recordRuntimeEnvironmentRuntimeId
} from '@/store/slices/runtime-status/runtime-status-connection-generation'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { clearRuntimeCompatibilityCache } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import {
  runtimeEnvironment,
  runtimeStatusEntry
} from '@/runtime/workspace-layout/server/testing/server-layout-frames.test-fixture'
import { useAppStore } from '@/store'
import { makeOpenFile } from '@/store/slices/editor/types/open-file.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import {
  runGitPathMutationWithEditorsHeld,
  saveEditorsBeforeStage
} from '../../../right-sidebar/source-control/commit/git-path-mutation-editor-hold'
import { attachEditorAutosaveController } from '../../autosave/editor-autosave-controller'
import { currentGitDiscardCount } from '../../autosave/editor-autosave-holds'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import {
  installStageSavesForOtherWindows,
  saveEditorsInOtherWindows
} from '@/components/right-sidebar/source-control/commit/save-editors-in-other-windows'
import { currentWindowKey } from '@/lib/workspace/ownership/window-ownership-client'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { DiffSection } from '../../diff/sections/diff-section-types'
import { stubGuardedDisk } from '../../save/queue/editor-save-guarded-disk-fixture'
import { useCombinedDiffSectionSave } from './use-combined-diff-section-save'

const provenance: EditorFileOperationProvenance = {
  generation: captureWorktreeOperationGenerationSnapshot({
    executionHostId: 'local',
    runtimeEnvironmentId: null
  }),
  ownershipProjection: 'explicit'
}

const file = makeOpenFile({
  id: 'all-changes',
  worktreeId: 'worktree',
  filePath: '/repo',
  mode: 'diff',
  operationProvenance: provenance
})

function editedSection(assertCurrent: () => void): DiffSection {
  const context = {
    target: { kind: 'local' as const },
    worktreeId: file.worktreeId,
    worktreePath: '/repo',
    expectedExecutionHostId: 'local' as const
  }
  const operation: NonNullable<DiffSection['operation']> = {
    file,
    provenance,
    context,
    mutationContext: () => context,
    assertAuthorityCurrent: assertCurrent,
    assertCurrent,
    activeConnectionGeneration: () => provenance.generation.runtimeConnectionGeneration,
    forkForSave: () => operation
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
    typedAtGitDiscardCount: currentGitDiscardCount(),
    diffResult: {
      kind: 'text',
      originalContent: 'base\n',
      modifiedContent: 'on disk\n',
      originalIsBinary: false,
      modifiedIsBinary: false
    },
    operation,
    largeDiffRenderLimit: null
  }
}

function renderSectionSave(
  assertCurrent: () => void,
  confirm: ConfirmationDialogContextValue | null = null,
  section = editedSection(assertCurrent),
  targetFile = file
) {
  return renderHook(
    () => {
      const [sections, setSections] = useState([section])
      const sectionsRef = useRef(sections)
      sectionsRef.current = sections
      return {
        sections,
        setSections,
        ...useCombinedDiffSectionSave({
          file: targetFile,
          isVisible: true,
          sections,
          sectionsRef,
          setSections
        })
      }
    },
    {
      wrapper: ({ children }) => (
        <ConfirmationDialogContext value={confirm}>{children}</ConfirmationDialogContext>
      )
    }
  )
}

function showEditedFileAsUnstaged(): void {
  useAppStore.setState({
    gitStatusByWorktree: {
      [file.worktreeId]: [{ path: 'edited.ts', status: 'modified', area: 'unstaged' }]
    }
  })
}

const stageEditedFile = (repoTarget: RuntimeClientTarget, connectionId?: string): Promise<void> =>
  act(() =>
    saveEditorsBeforeStage(
      { worktreeId: file.worktreeId, worktreePath: '/repo', repoTarget, connectionId },
      ['edited.ts']
    )
  )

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
  showEditedFileAsUnstaged()
  const { result } = renderSectionSave(() => {})

  const stage = stageEditedFile({ kind: 'local' })

  await (row.refusal ? expect(stage).rejects.toThrow(row.refusal) : stage)
  expect(disk.files.get('/repo/edited.ts')).toBe(row.staged ?? row.onDisk)
  expect(result.current.sections).toMatchObject([
    { modifiedContent: 'typed, not saved\n', dirty: row.staged === null }
  ])
})

// Data loss: the commit left out text typed in a combined diff in its own window, without a word.
it('saves the section when Stage runs in another window', async () => {
  const disk = stubGuardedDisk({ '/repo/edited.ts': 'on disk\n' })
  const tab = { windowKey: currentWindowKey(), isWindowOpen: true, fileHostId: 'local' }
  Object.assign(window.api, {
    ownership: { listOtherWindowTabs: async () => [{ ...tab, filePath: file.filePath }] }
  })
  renderSectionSave(() => {})
  const unsubs: (() => void)[] = []
  installStageSavesForOtherWindows(unsubs)

  try {
    await act(() =>
      saveEditorsInOtherWindows(
        {
          worktreeId: file.worktreeId,
          worktreePath: '/repo',
          runtimeEnvironmentId: null,
          hostId: 'local',
          gitHostId: 'local'
        },
        ['edited.ts']
      )
    )
    expect(disk.files.get('/repo/edited.ts')).toBe('typed, not saved\n')
  } finally {
    unsubs.forEach((unsubscribe) => unsubscribe())
  }
})

// Data loss: the commit got text that was undone while Cmd+S was still writing it.
it.each([
  { shown: 'on disk\n', name: 'undone since' },
  { shown: 'typed, not saved\n', name: 'unchanged' }
])('lets Stage read a section whose earlier save is still writing: $name', async ({ shown }) => {
  let finishWrite = (): void => {}
  const writing = new Promise<void>((resolve) => (finishWrite = resolve))
  const disk = stubGuardedDisk({ '/repo/edited.ts': 'on disk\n' }, () => writing)
  showEditedFileAsUnstaged()
  const { result } = renderSectionSave(() => {})
  const save = result.current.handleSectionSaveRef.current(0)
  await vi.waitFor(() => expect(disk.writeFile).toHaveBeenCalled())
  act(() =>
    result.current.setSections((prev) =>
      prev.map((s) => ({ ...s, modifiedContent: shown, dirty: false }))
    )
  )

  const stage = stageEditedFile({ kind: 'local' })
  finishWrite()
  await Promise.all([save, stage])

  expect(disk.files.get('/repo/edited.ts')).toBe(shown)
})

// Data loss: a diff that grew too large to show drops its stored text, which must not reach the file.
it('leaves a file alone that the earlier save made too large to show', async () => {
  const typed = 'typed, not saved\n'.repeat(600_000)
  let finishWrite = (): void => {}
  const writing = new Promise<void>((resolve) => (finishWrite = resolve))
  const disk = stubGuardedDisk({ '/repo/edited.ts': 'on disk\n' }, () => writing)
  showEditedFileAsUnstaged()
  const { result } = renderSectionSave(() => {})
  act(() =>
    result.current.setSections((prev) => prev.map((s) => ({ ...s, modifiedContent: typed })))
  )
  const save = result.current.handleSectionSaveRef.current(0)
  await vi.waitFor(() => expect(disk.writeFile).toHaveBeenCalled())

  const stage = stageEditedFile({ kind: 'local' })
  finishWrite()
  await Promise.all([save, stage])

  expect(disk.files.get('/repo/edited.ts')?.length).toBe(typed.length)
  expect(result.current.sections).toMatchObject([{ modifiedContent: '', dirty: false }])
})

// Data loss: converting a file to UTF-8 can't be undone, so Stage must not offer or do it.
it('refuses to stage a file that is not UTF-8 without asking to convert it', async () => {
  const disk = stubGuardedDisk({ '/repo/edited.ts': 'on disk\n' })
  disk.writeFile.mockResolvedValueOnce({ ok: false, diskConflict: 'not-utf8' })
  const confirm = vi.fn(async () => true)
  showEditedFileAsUnstaged()
  renderSectionSave(() => {}, confirm)

  await expect(stageEditedFile({ kind: 'local' })).rejects.toThrow(/isn't UTF-8 text/)

  expect(confirm).not.toHaveBeenCalled()
  expect(disk.files.get('/repo/edited.ts')).toBe('on disk\n')
})

// Data loss: the same worktree on another host is a different file.
it.each<{ stagedOn: string; repoTarget: RuntimeClientTarget; connectionId?: string }>([
  { stagedOn: 'env-2', repoTarget: { kind: 'environment', environmentId: 'env-2' } },
  { stagedOn: 'ssh:box', repoTarget: { kind: 'local' }, connectionId: 'box' }
])('leaves a local View all unsaved when Stage runs on $stagedOn', async (row) => {
  const disk = stubGuardedDisk({ '/repo/edited.ts': 'on disk\n' })
  showEditedFileAsUnstaged()
  const { result } = renderSectionSave(() => {})

  await stageEditedFile(row.repoTarget, row.connectionId)

  expect(disk.files.get('/repo/edited.ts')).toBe('on disk\n')
  expect(result.current.sections).toMatchObject([{ dirty: true }])
})

function turnOnAutoSave(): () => void {
  vi.useFakeTimers()
  const { settings } = useAppStore.getState()
  useAppStore.setState({
    settings: {
      ...getDefaultSettings('/home/dev'),
      editorAutoSave: true,
      editorAutoSaveDelayMs: 500
    }
  })
  return () => {
    useAppStore.setState({ settings })
    vi.useRealTimers()
  }
}

// Data loss: with Auto save on, text typed in "View all" was never saved and was gone after quitting.
it.each([
  { onDisk: 'on disk\n', name: 'saves it' },
  { onDisk: 'by an agent\n', name: 'leaves a file alone that changed meanwhile' }
])('auto saves typed text after the pause: $name', async ({ onDisk }) => {
  const turnOffAutoSave = turnOnAutoSave()
  const disk = stubGuardedDisk({ '/repo/edited.ts': onDisk })
  try {
    const { result } = renderSectionSave(() => {})
    await act(() => vi.advanceTimersByTimeAsync(500))

    const saved = onDisk === 'on disk\n'
    expect(disk.files.get('/repo/edited.ts')).toBe(saved ? 'typed, not saved\n' : onDisk)
    expect(result.current.sections).toMatchObject([
      {
        modifiedContent: 'typed, not saved\n',
        dirty: !saved,
        saveConflict: saved ? undefined : true
      }
    ])
  } finally {
    turnOffAutoSave()
  }
})

// Race: an auto save could write the typed text back over the file that Discard just restored.
it.each([
  { pressedAfterMs: 100, name: 'during the pause' },
  { pressedAfterMs: 500, name: 'while the auto save is writing' },
  { pressedAfterMs: 100, name: 'while the view is closed', viewClosed: true }
])('keeps the file that Discard restored $name', async ({ pressedAfterMs, viewClosed }) => {
  let finishWrite = (): void => {}
  const writing = new Promise<void>((resolve) => (finishWrite = resolve))
  const turnOffAutoSave = turnOnAutoSave()
  const disk = stubGuardedDisk({ '/repo/edited.ts': 'on disk\n' }, () => writing)
  useAppStore.setState({
    worktreesByRepo: {
      repo: [makeWorktree({ id: file.worktreeId, repoId: 'repo', hostId: 'local' })]
    }
  })
  const detachController = attachEditorAutosaveController(useAppStore)
  try {
    const { result, unmount } = renderSectionSave(() => {})
    await act(() => vi.advanceTimersByTimeAsync(pressedAfterMs))
    if (viewClosed) {
      unmount()
    }
    const discard = runGitPathMutationWithEditorsHeld(
      { worktreeId: file.worktreeId, worktreePath: '/repo', repoTarget: { kind: 'local' } },
      ['edited.ts'],
      // Same text as loaded, as after a mode-only change, so the disk check alone would let it pass.
      async () => disk.files.set('/repo/edited.ts', 'on disk\n')
    )
    await act(() => vi.advanceTimersByTimeAsync(0))
    finishWrite()
    await act(() => discard)
    await act(() => vi.advanceTimersByTimeAsync(5000))
    expect(disk.files.get('/repo/edited.ts')).toBe('on disk\n')

    // Coming back from another tab shows the section that the view remembered.
    const [remembered] = result.current.sections
    unmount()
    renderSectionSave(() => {}, null, remembered)
    await act(() => vi.advanceTimersByTimeAsync(5000))
    expect(disk.files.get('/repo/edited.ts')).toBe('on disk\n')
  } finally {
    detachController()
    turnOffAutoSave()
  }
})

// Race: the next auto save compared the disk with the text before the last write, so it was refused.
it('auto saves what was typed while the auto save before it was writing', async () => {
  let finishWrite = (): void => {}
  const writing = new Promise<void>((resolve) => (finishWrite = resolve))
  const turnOffAutoSave = turnOnAutoSave()
  const disk = stubGuardedDisk({ '/repo/edited.ts': 'on disk\n' }, () => writing)
  try {
    const { result } = renderSectionSave(() => {})
    await act(() => vi.advanceTimersByTimeAsync(500))
    act(() =>
      result.current.setSections((prev) =>
        prev.map((s) => ({ ...s, modifiedContent: 'typed during the write\n' }))
      )
    )
    await act(() => vi.advanceTimersByTimeAsync(500))
    // One act, so the queued save starts before React shows the first save's result.
    await act(async () => {
      finishWrite()
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(disk.files.get('/repo/edited.ts')).toBe('typed during the write\n')
    expect(result.current.sections).toMatchObject([
      { modifiedContent: 'typed during the write\n', dirty: false, saveConflict: undefined }
    ])
  } finally {
    turnOffAutoSave()
  }
})

// Data loss: the reopened view took its own save for unsaved text and wrote it over a later undo on disk.
it('does not repeat an auto save that ended after its view closed', async () => {
  let finishWrite = (): void => {}
  const writing = new Promise<void>((resolve) => (finishWrite = resolve))
  const turnOffAutoSave = turnOnAutoSave()
  const disk = stubGuardedDisk({ '/repo/edited.ts': 'on disk\n' }, () => writing)
  try {
    const closed = renderSectionSave(() => {})
    await act(() => vi.advanceTimersByTimeAsync(500))
    const [remembered] = closed.result.current.sections
    closed.unmount()
    finishWrite()
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(disk.files.get('/repo/edited.ts')).toBe('typed, not saved\n')

    disk.files.set('/repo/edited.ts', 'on disk\n')
    const { result } = renderSectionSave(() => {}, null, remembered)
    await act(() => vi.advanceTimersByTimeAsync(500))
    expect(disk.files.get('/repo/edited.ts')).toBe('on disk\n')
    expect(result.current.sections).toMatchObject([{ dirty: true, saveConflict: true }])
  } finally {
    turnOffAutoSave()
  }
})

// Race: saving a combined-diff section on a sleeping WSL host wakes it (G -> G+1); pre-send and
// post-write ownership checks must hold to the woken runtime and record editor_save_wake_ok.
it('saves a remote combined-diff section across WSL wake after idle stop, counts wake once, and counts post-write owner change', async () => {
  const env = 'wsl:Ubuntu'
  const host = `runtime:${encodeURIComponent(env)}` as const
  const wtPath = '/home/dev/repo'
  const makeWt = (path: string) =>
    makeWorktree({ id: 'wt-d', repoId: 'r-d', path, hostId: host, runtimeOwnerEnvironmentId: env })
  clearRuntimeCompatibilityCache()
  clearRuntimeEnvironmentConnectionGenerations()
  replaceRuntimeEnvironmentRevisions([{ id: env, createdAt: 1, pairingRevision: 1 }])
  recordRuntimeEnvironmentRuntimeId(env, 'rt-0')
  const remoteFile = makeOpenFile({
    id: 'all-wsl',
    worktreeId: 'wt-d',
    filePath: wtPath,
    runtimeEnvironmentId: env,
    mode: 'diff'
  })
  useAppStore.setState({
    runtimeEnvironments: [runtimeEnvironment(env, 'rt-0', 1)],
    runtimeEnvironmentCatalogHydrated: true,
    runtimeStatusByEnvironmentId: new Map([[env, runtimeStatusEntry('rt-0', true)]]),
    repos: [
      {
        id: 'r-d',
        path: wtPath,
        displayName: 'r',
        badgeColor: '#000',
        addedAt: 1,
        executionHostId: host
      }
    ],
    worktreesByRepo: { 'r-d': [makeWt(wtPath)] },
    openFiles: [remoteFile]
  })
  const loaded = acquireEditorFileOperation(useAppStore.getState, remoteFile, {
    filePath: `${wtPath}/edited.ts`,
    worktreePath: wtPath
  })
  useAppStore.getState().markEnvironmentSshStateStale(env)
  const syncedFile = useAppStore.getState().openFiles[0]!
  const remoteSection: DiffSection = {
    ...editedSection(() => {}),
    operation: { ...loaded, context: { ...loaded.context, worktreePath: wtPath } }
  }
  const writes: string[] = []
  const track = vi.fn()
  let [woke, moveOnWrite] = [false, false]
  vi.stubGlobal('api', {
    telemetryTrack: track,
    runtimeEnvironments: {
      call: vi.fn(async (req: { method: string; params?: { content?: string } }) => {
        if (req.method === 'status.get') {
          if (!woke) {
            woke = true
            advanceRuntimeEnvironmentConnectionGeneration(env)
            recordRuntimeEnvironmentRuntimeId(env, 'rt-1')
          }
          return createCompatibleRuntimeStatusResponse('rt-1')
        }
        writes.push(String(req.params?.content ?? ''))
        if (moveOnWrite) {
          useAppStore.setState({ worktreesByRepo: { 'r-d': [makeWt('/home/dev/moved')] } })
        }
        return { id: 'w', ok: true, result: { ok: true }, _meta: { runtimeId: 'rt-1' } }
      })
    }
  })
  try {
    const { result } = renderSectionSave(() => {}, null, remoteSection, syncedFile)
    const save = async (next?: string) => {
      if (next !== undefined) {
        act(() =>
          result.current.setSections((p) =>
            p.map((s) => ({ ...s, modifiedContent: next, dirty: true }))
          )
        )
      }
      await act(async () => void (await result.current.handleSectionSaveRef.current(0)))
    }
    await save()
    expect([writes, result.current.sections[0]?.dirty]).toEqual([['typed, not saved\n'], false])
    expect(track).toHaveBeenCalledTimes(1)
    expect(track).toHaveBeenCalledWith('remote_outcome_observed', { key: 'editor_save_wake_ok' })
    await save('second\n')
    expect([writes, result.current.sections[0]?.dirty]).toEqual([
      ['typed, not saved\n', 'second\n'],
      false
    ])
    expect(track).toHaveBeenCalledTimes(1)
    moveOnWrite = true
    await save('third\n')
    expect(result.current.sections[0]?.dirty).toBe(true)
    expect(track).toHaveBeenCalledTimes(2)
    expect(track).toHaveBeenLastCalledWith('remote_outcome_observed', {
      key: 'editor_save_owner_changed'
    })
  } finally {
    replaceRuntimeEnvironmentRevisions([])
    clearRuntimeCompatibilityCache()
    clearRuntimeEnvironmentConnectionGenerations()
  }
})
