// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js'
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
import * as cg from '@/store/slices/runtime-status/runtime-status-connection-generation'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { clearRuntimeCompatibilityCache } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import * as lf from '@/runtime/workspace-layout/server/testing/server-layout-frames.test-fixture'
import { useAppStore } from '@/store'
import { stubCanvasMeasureText } from '@/test-support/monaco/canvas-measure-text-stub'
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
import {
  claimCombinedDiffView,
  clearCombinedDiffViewMemory,
  rememberCombinedDiffView
} from '../remember-view/combined-diff-view-cache'
import {
  hasUnsavedViewAllText,
  viewAllTextPlaces
} from '@/app-shell/window-ownership/typed-diff-text'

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
    operation: {
      file,
      provenance,
      context,
      mutationContext: () => context,
      assertAuthorityCurrent: assertCurrent,
      assertCurrent,
      activeConnectionGeneration: () => provenance.generation.runtimeConnectionGeneration,
      forkForSave() {
        return this
      }
    },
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

const formattedResponse = {
  id: '1',
  ok: true,
  result: { kind: 'formatted', text: 'formatted\n' },
  _meta: { runtimeId: 'local' }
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

// Race: formatted text put into the editor after a Discard counted as typed after it, so a later auto save could write it back.
it('leaves the editor and the file alone when Discard runs while the formatter does', async () => {
  stubCanvasMeasureText()
  const model = monaco.editor.createModel('typed, not saved\n', 'plaintext')
  const editor = monaco.editor.create(document.createElement('div'), { model })
  const turnOffAutoSave = turnOnAutoSave()
  useAppStore.setState({
    settings: { ...useAppStore.getState().settings!, editorFormatOnSave: true },
    worktreesByRepo: {
      repo: [makeWorktree({ id: file.worktreeId, repoId: 'repo', hostId: 'local' })]
    }
  })
  const disk = stubGuardedDisk({ '/repo/edited.ts': 'on disk\n' })
  let finishFormat = (_response: unknown): void => {}
  const formatText = vi.fn(() => new Promise((resolve) => (finishFormat = resolve)))
  // The editor needs the real window, which the disk stub replaces.
  vi.unstubAllGlobals()
  vi.stubGlobal('api', { fs: { writeFile: disk.writeFile }, runtime: { call: formatText } })
  const detachController = attachEditorAutosaveController(useAppStore)
  try {
    const { result } = renderSectionSave(() => {})
    const typedAtGitDiscardCount = currentGitDiscardCount()
    result.current.modifiedEditorsRef.current.set(0, editor)
    model.onDidChangeContent(() =>
      result.current.setSections((prev) =>
        prev.map((s) => ({
          ...s,
          modifiedContent: model.getValue(),
          typedAtGitDiscardCount: currentGitDiscardCount()
        }))
      )
    )
    await act(() => vi.advanceTimersByTimeAsync(500))
    expect(formatText).toHaveBeenCalledOnce()

    const discard = runGitPathMutationWithEditorsHeld(
      { worktreeId: file.worktreeId, worktreePath: '/repo', repoTarget: { kind: 'local' } },
      ['edited.ts'],
      async () => disk.files.set('/repo/edited.ts', 'on disk\n')
    )
    await act(async () => {
      finishFormat(formattedResponse)
      await discard
    })
    await act(() => vi.advanceTimersByTimeAsync(5000))

    expect(disk.files.get('/repo/edited.ts')).toBe('on disk\n')
    expect(model.getValue()).toBe('typed, not saved\n')
    expect(result.current.sections).toMatchObject([
      { modifiedContent: 'typed, not saved\n', typedAtGitDiscardCount }
    ])
  } finally {
    detachController()
    turnOffAutoSave()
    editor.dispose()
    model.dispose()
  }
})

// Data loss: closing "View all" while the formatter ran dropped the save, and with it the typed text.
it('writes the formatted text when the tab closes while the formatter runs', async () => {
  const disk = stubGuardedDisk({ '/repo/edited.ts': 'on disk\n' })
  let finishFormat = (_response: unknown): void => {}
  const formatText = vi.fn(() => new Promise((resolve) => (finishFormat = resolve)))
  Object.assign(window.api, { runtime: { call: formatText } })
  const { settings } = useAppStore.getState()
  useAppStore.setState({
    settings: { ...getDefaultSettings('/home/dev'), editorFormatOnSave: true }
  })
  try {
    let isTabOpen = true
    const section = editedSection(() => {})
    section.operation!.assertCurrent = () => {
      if (!isTabOpen) {
        throw new Error(getOwnerChangedMessage())
      }
    }
    const { result, unmount } = renderSectionSave(() => {}, null, section)
    const save = result.current.handleSectionSaveRef.current(0)
    await vi.waitFor(() => expect(formatText).toHaveBeenCalledOnce())
    isTabOpen = false
    unmount()
    finishFormat(formattedResponse)
    await save

    expect(disk.files.get('/repo/edited.ts')).toBe('formatted\n')
  } finally {
    useAppStore.setState({ settings })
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

// Data loss: a save still writing marked the old text as typed, and the next auto save put it over the typed text.
it.each([
  { move: 'goes on', backAfter: null, next: undefined, conflict: undefined },
  { move: 'is refused during the write', backAfter: 'start', next: undefined, conflict: undefined },
  { move: 'is refused after the write', backAfter: 'end', next: undefined, conflict: undefined },
  { move: 'is refused, then typed in', backAfter: 'end', next: 'typed more\n', conflict: true }
])('keeps text handed to another tab while its save writes: the move $move', async (row) => {
  let finishWrite = (): void => {}
  const writing = new Promise<void>((resolve) => (finishWrite = resolve))
  const turnOffAutoSave = turnOnAutoSave()
  const disk = stubGuardedDisk({ '/repo/edited.ts': 'on disk\n' }, () => writing)
  const lease = claimCombinedDiffView('view', file.worktreeId, {
    contentKey: 'all',
    scopeId: 'tab-all',
    isScopeOpen: () => true
  })
  try {
    const { result } = renderSectionSave(() => {})
    const { setSections } = result.current
    lease.setSections = setSections
    const remember = (): void =>
      rememberCombinedDiffView(lease, {
        view: {
          entrySignature: '',
          gitStatusSignature: '',
          sectionHeights: {},
          loadedIndices: [],
          sections: result.current.sections
        }
      })
    remember()
    await act(() => vi.advanceTimersByTimeAsync(500))
    expect(disk.writeFile).toHaveBeenCalledOnce()

    const typed = viewAllTextPlaces(file, 'tab-all')[0]?.read()
    act(() => typed?.clear())
    if (row.backAfter === 'start') {
      act(() => void typed?.giveBack())
    }
    await act(async () => {
      finishWrite()
      await vi.advanceTimersByTimeAsync(0)
    })
    remember()
    expect(hasUnsavedViewAllText('tab-all')).toBe(false)
    if (row.backAfter === 'end') {
      act(() => void typed?.giveBack())
    }
    const { next } = row
    if (next) {
      act(() => setSections((prev) => prev.map((s) => ({ ...s, modifiedContent: next }))))
    }
    await act(() => vi.advanceTimersByTimeAsync(5000))

    expect(disk.files.get('/repo/edited.ts')).toBe('typed, not saved\n')
    expect(result.current.sections).toMatchObject([
      {
        modifiedContent: next ?? (row.backAfter ? 'typed, not saved\n' : 'on disk\n'),
        dirty: row.conflict === true,
        saveConflict: row.conflict
      }
    ])
  } finally {
    clearCombinedDiffViewMemory()
    turnOffAutoSave()
  }
})

// Race: combined-diff section save across WSL wake holds to woken runtime and records wake once.
it('saves remote combined-diff section across WSL wake and counts post-write owner change', async () => {
  const [env, wp] = ['wsl:Ubuntu', '/home/dev/repo']
  const host = `runtime:${encodeURIComponent(env)}` as const
  const mkWt = (path: string) =>
    makeWorktree({ id: 'wt-d', repoId: 'r-d', path, hostId: host, runtimeOwnerEnvironmentId: env })
  const clear = () => (
    replaceRuntimeEnvironmentRevisions([]),
    clearRuntimeCompatibilityCache(),
    cg.clearRuntimeEnvironmentConnectionGenerations()
  )
  clear()
  replaceRuntimeEnvironmentRevisions([{ id: env, createdAt: 1, pairingRevision: 1 }])
  cg.recordRuntimeEnvironmentRuntimeId(env, 'rt-0')
  const fm = { id: 'all-wsl', worktreeId: 'wt-d', filePath: wp, runtimeEnvironmentId: env }
  const rf = makeOpenFile({ ...fm, mode: 'diff' })
  const r = { id: 'r-d', path: wp, displayName: 'r', badgeColor: '#0', addedAt: 1 }
  const s1 = { runtimeEnvironments: [lf.runtimeEnvironment(env, 'rt-0', 1)], openFiles: [rf] }
  const s2 = { runtimeStatusByEnvironmentId: new Map([[env, lf.runtimeStatusEntry('rt-0', true)]]) }
  const s3 = { runtimeEnvironmentCatalogHydrated: true, repos: [{ ...r, executionHostId: host }] }
  useAppStore.setState({ ...s1, ...s2, ...s3, worktreesByRepo: { 'r-d': [mkWt(wp)] } })
  const res = { filePath: `${wp}/e.ts`, worktreePath: wp }
  const loaded = acquireEditorFileOperation(useAppStore.getState, rf, res)
  useAppStore.getState().markEnvironmentSshStateStale(env)
  const [writes, track]: [string[], ReturnType<typeof vi.fn>] = [[], vi.fn()]
  let [woke, move] = [false, false]
  let runtimeId = 'rt-1'
  const onW = () => (
    (woke = true),
    cg.advanceRuntimeEnvironmentConnectionGeneration(env),
    cg.recordRuntimeEnvironmentRuntimeId(env, 'rt-1')
  )
  const call = vi.fn(async (req: { method: string; params?: { content?: string } }) => {
    if (req.method === 'status.get') {
      return (!woke && onW(), createCompatibleRuntimeStatusResponse(runtimeId))
    }
    if (req.method === 'files.formatText') {
      runtimeId = 'rt-2'
      clearRuntimeCompatibilityCache()
      const result = { kind: 'formatted', text: 'formatted\n' }
      return { id: 'f', ok: true, result, _meta: { runtimeId: 'rt-1' } }
    }
    writes.push(String(req.params?.content ?? ''))
    void (move && useAppStore.setState({ worktreesByRepo: { 'r-d': [mkWt('/home/dev/moved')] } }))
    return { id: 'w', ok: true, result: { ok: true }, _meta: { runtimeId } }
  })
  vi.stubGlobal('api', { telemetryTrack: track, runtimeEnvironments: { call } })
  try {
    const op = { ...loaded, context: { ...loaded.context, worktreePath: wp } }
    const sec: DiffSection = { ...editedSection(() => {}), operation: op }
    const { result } = renderSectionSave(() => {}, null, sec, rf)
    const save = async (next?: string) => {
      const up = (p: DiffSection[]) => p.map((s) => ({ ...s, modifiedContent: next!, dirty: true }))
      void (next !== undefined && act(() => result.current.setSections(up)))
      await act(async () => void (await result.current.handleSectionSaveRef.current(0)))
    }
    const obs = (key: string) => ['remote_outcome_observed', { key }] as const
    await save()
    expect([writes, result.current.sections[0]?.dirty]).toEqual([['typed, not saved\n'], false])
    expect(track).toHaveBeenCalledWith(...obs('editor_save_wake_ok'))
    await save('second\n')
    expect([writes, track.mock.calls.length]).toEqual([['typed, not saved\n', 'second\n'], 1])
    // Another server took over after formatting, so the formatted text must not be written there.
    const settings = { ...getDefaultSettings('/home/dev'), editorFormatOnSave: true }
    useAppStore.setState({ settings })
    await save('not here\n')
    expect([writes.length, result.current.sections[0]?.dirty]).toEqual([2, true])
    useAppStore.setState({ settings: getDefaultSettings('/home/dev') })
    await ((move = true), save('third\n'))
    expect([result.current.sections[0]?.dirty, track.mock.calls.length]).toEqual([true, 2])
    expect(track).toHaveBeenLastCalledWith(...obs('editor_save_owner_changed'))
  } finally {
    clear()
  }
})
