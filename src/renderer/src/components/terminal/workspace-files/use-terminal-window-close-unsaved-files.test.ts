// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  ORCA_EDITOR_PREPARE_HOT_EXIT_EVENT,
  type EditorPrepareHotExitDetail
} from '#shared/editor/saving/editor-save-events'
import { dispatchWindowCloseRequest } from '@/app-shell/shutdown/window-close-request-coordinator'
import { requestLazyChunkRecoveryReload } from '@/app-shell/startup/lazy-chunk-recovery-reload'
import { registerUpdaterBeforeUnloadBypass } from '@/app-shell/updates/updater-beforeunload'
import { useRepositoryIssueCommand } from '@/components/settings/repository/hooks/use-repository-issue-command'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { unmarkDroppedEdits } from '@/store/slices/editor/closing/edits-dropped-on-close'
import { buildWorkspaceSessionPayload } from '@/lib/workspace/persistence/workspace-session'
import { beginPendingTab } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { useAppStore } from '@/store/index'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { ORCA_RENDERER_UNLOAD_PREVENTED_EVENT } from '#shared/app-lifecycle/shutdown/renderer-shutdown-events'
import { useTerminalController } from '../workbench/use-terminal-controller'

const nativeAnswers: string[] = []

function unsavedFile(name: string): OpenFile {
  return {
    id: `/repo/${name}`,
    filePath: `/repo/${name}`,
    relativePath: name,
    worktreeId: 'wt-1',
    language: 'plaintext',
    isDirty: true,
    mode: 'edit'
  }
}

/** The files and unsaved text a restart would bring back. */
function storedFiles() {
  const session = buildWorkspaceSessionPayload(useAppStore.getState())
  return session.openFilesByWorktree?.['wt-1']?.map((file) => [
    file.relativePath,
    file.dirtyDraftContent
  ])
}

beforeEach(() => {
  vi.useFakeTimers()
  const subscribe = () => () => {}
  vi.stubGlobal('api', {
    browser: {
      onAudioStateChanged: subscribe,
      onDownloadFinished: subscribe,
      onDownloadRequested: subscribe,
      onGuestDiscardProtectionChanged: subscribe,
      onGuestIdleDiscardDue: subscribe
    },
    ui: {
      confirmWindowClose: () => nativeAnswers.push('close'),
      cancelWindowClose: () => nativeAnswers.push('cancel')
    },
    app: {
      awaitBeforeUnloadCheckpoint: () => Promise.resolve(),
      onAutomaticUnload: subscribe
    }
  })
  useAppStore.setState({
    openFiles: [unsavedFile('a.txt'), unsavedFile('b.txt')],
    editorDrafts: { '/repo/a.txt': 'edit a', '/repo/b.txt': 'edit b' }
  })
})

afterEach(() => {
  cleanup()
  unmarkDroppedEdits()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  nativeAnswers.length = 0
  useAppStore.setState(useAppStore.getInitialState(), true)
})

const settled = (step: () => unknown) =>
  act(async () => {
    await step()
    await vi.advanceTimersByTimeAsync(1000)
  })
const quit = () => settled(() => dispatchWindowCloseRequest({ isQuitting: true }))
const renderTerminal = () =>
  renderHook(() => useTerminalController(), { wrapper: ConfirmationDialogProvider }).result

it("drops Don't Save text only once the quit goes through, and never a tab", async () => {
  const result = renderTerminal()

  await quit()
  await settled(() => result.current.handleSaveDialogDiscard())
  await settled(() => result.current.handleSaveDialogCancel())
  expect(nativeAnswers).toEqual(['cancel'])
  expect(storedFiles()).toEqual([
    ['a.txt', 'edit a'],
    ['b.txt', 'edit b']
  ])

  await quit()
  await settled(() => result.current.handleSaveDialogDiscard())
  await settled(() => result.current.handleSaveDialogDiscard())
  expect(nativeAnswers).toEqual(['cancel', 'close'])
  expect(storedFiles()).toEqual([
    ['a.txt', undefined],
    ['b.txt', undefined]
  ])
})

it("voids Don't Save when another window cancels the quit, and asks again at the next one", async () => {
  const result = renderTerminal()

  await quit()
  await settled(() => result.current.handleSaveDialogDiscard())
  expect(result.current.saveDialogFileId).toBe('/repo/b.txt')
  await settled(() => window.dispatchEvent(new Event(ORCA_RENDERER_UNLOAD_PREVENTED_EVENT)))
  expect(result.current.saveDialogFileId).toBeNull()
  expect(nativeAnswers).toEqual([])
  expect(storedFiles()).toEqual([
    ['a.txt', 'edit a'],
    ['b.txt', 'edit b']
  ])

  await quit()
  expect(result.current.saveDialogFileId).toBe('/repo/a.txt')
})

it("keeps an edit made after Don't Save, and the window with it", async () => {
  const result = renderTerminal()

  await quit()
  await settled(() => result.current.handleSaveDialogDiscard())
  await settled(() => {
    result.current.handleSaveDialogDiscard()
    useAppStore.getState().setEditorDraft('/repo/a.txt', 'edit a, continued')
    useAppStore.getState().markFileDirty('/repo/a.txt', true)
  })
  expect(nativeAnswers).toEqual(['cancel'])
  expect(storedFiles()).toEqual([
    ['a.txt', 'edit a, continued'],
    ['b.txt', 'edit b']
  ])
})

it('still asks before Orca Web closes over unsaved text while a reload waits for a save', async () => {
  vi.stubGlobal('__ORCA_WEB_CLIENT__', true)
  const unregister = registerUpdaterBeforeUnloadBypass()
  let refuse: EditorPrepareHotExitDetail['reject'] = () => {}
  const waitForSave = (event: Event): void => {
    if (!(event instanceof CustomEvent)) {
      return
    }
    const detail: EditorPrepareHotExitDetail = event.detail
    detail.claim()
    refuse = detail.reject
  }
  window.addEventListener(ORCA_EDITOR_PREPARE_HOT_EXIT_EVENT, waitForSave)
  renderTerminal()
  const reload = requestLazyChunkRecoveryReload(window)
  await settled(() => {})

  const tabClose = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(tabClose)
  refuse('not saved')
  const outcome = await reload
  window.removeEventListener(ORCA_EDITOR_PREPARE_HOT_EXIT_EVENT, waitForSave)
  unregister()

  expect(tabClose.defaultPrevented).toBe(true)
  expect(outcome).toBe('checkpoint-refused')
})

it.each(['the final session write fails', 'another window cancels'])(
  'stores the text of a dropped untitled file again when %s',
  async (veto) => {
    const checkpoint = Promise.withResolvers<void>()
    vi.stubGlobal('api', {
      ...window.api,
      fs: { stat: () => Promise.resolve({ size: 0 }), deletePath: () => Promise.resolve() },
      app: { awaitBeforeUnloadCheckpoint: () => checkpoint.promise }
    })
    useAppStore.setState({
      openFiles: [{ ...unsavedFile('untitled.md'), isUntitled: true }],
      editorDrafts: { '/repo/untitled.md': 'edit' }
    })
    const result = renderTerminal()

    await quit()
    await settled(() => result.current.handleSaveDialogDiscard())
    expect(useAppStore.getState().openFiles).toEqual([])
    await settled(() =>
      veto === 'another window cancels'
        ? window.dispatchEvent(new Event(ORCA_RENDERER_UNLOAD_PREVENTED_EVENT))
        : checkpoint.reject(new Error('disk full'))
    )

    expect(storedFiles()).toEqual([['untitled.md', 'edit']])
    checkpoint.resolve()
  }
)

it.each(['finishes', 'hangs'])(
  'closes the window only after a dropped untitled file is deleted (delete %s)',
  async (deletion) => {
    const worktreeId = FLOATING_TERMINAL_WORKTREE_ID
    const file = { ...unsavedFile('untitled.md'), worktreeId, isUntitled: true }
    const tab: Tab = {
      id: 'tab-1',
      entityId: file.id,
      groupId: 'group-1',
      worktreeId,
      contentType: 'editor',
      label: 'untitled.md',
      customLabel: null,
      color: null,
      sortOrder: 0,
      createdAt: 0
    }
    const deleted = Promise.withResolvers<void>()
    const deletePath = vi.fn(() => deleted.promise)
    vi.stubGlobal('api', {
      ...window.api,
      fs: { stat: () => Promise.resolve({ size: 0 }), deletePath }
    })
    useAppStore.setState({
      openFiles: [file],
      editorDrafts: { [file.id]: 'edit' },
      unifiedTabsByWorktree: { [worktreeId]: [tab] }
    })
    const result = renderTerminal()

    await quit()
    const answerTabClose = beginPendingTab(tab.id, worktreeId, file.id, { kind: 'close' })
    await settled(() => result.current.handleSaveDialogDiscard())
    expect(deletePath).not.toHaveBeenCalled()
    expect(nativeAnswers).toEqual([])

    await act(async () => {
      useAppStore.setState({ unifiedTabsByWorktree: {} })
      answerTabClose(tab.id)
      await vi.dynamicImportSettled()
    })
    expect(deletePath).toHaveBeenCalledTimes(1)
    expect(nativeAnswers).toEqual([])

    await settled(() => deletion === 'finishes' && deleted.resolve())
    expect(nativeAnswers).toEqual(['close'])
  }
)

it.each(['finishes', 'hangs'])(
  'saves a settings field still being typed in before a quit closes the window (save %s)',
  async (save) => {
    const written = Promise.withResolvers<void>()
    const writeIssueCommand = vi.fn(() => written.promise)
    vi.stubGlobal('api', {
      ...window.api,
      hooks: {
        readIssueCommand: () => Promise.resolve({ status: 'ok', localContent: 'old' }),
        writeIssueCommand
      }
    })
    const { result } = renderHook(() =>
      useRepositoryIssueCommand({
        repoId: 'repo-1',
        repoHostIdentity: 'local repo-1',
        selectedHostId: 'local'
      })
    )
    await settled(() => {})
    await settled(() => result.current.setIssueCommandDraft('typed'))

    await settled(() => void dispatchWindowCloseRequest({ isQuitting: true }))
    expect(writeIssueCommand).toHaveBeenCalledWith(
      expect.objectContaining({ repoId: 'repo-1', content: 'typed' })
    )
    expect(nativeAnswers).toEqual([])
    await act(async () => result.current.setIssueCommandDraft('typed meanwhile'))

    await settled(() => save === 'finishes' && written.resolve())
    expect(nativeAnswers).toEqual(['close'])
    if (save === 'finishes') {
      expect(writeIssueCommand).toHaveBeenLastCalledWith(
        expect.objectContaining({ content: 'typed meanwhile' })
      )
    }
    written.resolve()
  }
)

it.each([
  ['old', 'typed'],
  ['refused', undefined]
])('waits for the first read before saving text typed over it (read: %s)', async (read, saved) => {
  const answer = Promise.withResolvers<object>()
  const writeIssueCommand = vi.fn(() => Promise.resolve())
  vi.stubGlobal('api', {
    ...window.api,
    hooks: { readIssueCommand: () => answer.promise, writeIssueCommand }
  })
  const { result } = renderHook(() =>
    useRepositoryIssueCommand({
      repoId: 'repo-1',
      repoHostIdentity: 'local repo-1',
      selectedHostId: 'local'
    })
  )
  await settled(() => result.current.setIssueCommandDraft('typed'))

  await settled(() => void dispatchWindowCloseRequest({ isQuitting: true }))
  expect(writeIssueCommand).not.toHaveBeenCalled()
  expect(nativeAnswers).toEqual([])

  answer.resolve(
    read === 'refused'
      ? { status: 'error', refusedWslDistro: 'Ubuntu' }
      : { status: 'ok', localContent: read }
  )
  await settled(() => {})
  expect(writeIssueCommand.mock.calls).toEqual(
    saved ? [[expect.objectContaining({ content: saved })]] : []
  )
  // Typed text the refused read could not save stops the first close; the next one goes through.
  expect(nativeAnswers).toEqual(saved ? ['close'] : ['cancel'])
})

it('keeps the window open once when saving an issue command fails on close', async () => {
  const writeIssueCommand = vi.fn(() => Promise.reject(new Error('write failed')))
  vi.stubGlobal('api', {
    ...window.api,
    hooks: {
      readIssueCommand: () => Promise.resolve({ status: 'ok', localContent: 'old' }),
      writeIssueCommand
    }
  })
  const { result } = renderHook(() =>
    useRepositoryIssueCommand({
      repoId: 'repo-1',
      repoHostIdentity: 'local repo-1',
      selectedHostId: 'local'
    })
  )
  await settled(() => {})
  await settled(() => result.current.setIssueCommandDraft('typed'))

  await settled(() => void dispatchWindowCloseRequest({ isQuitting: true }))
  expect(writeIssueCommand).toHaveBeenCalledWith(
    expect.objectContaining({ repoId: 'repo-1', content: 'typed' })
  )
  expect(nativeAnswers).toEqual(['cancel'])

  await settled(() => void dispatchWindowCloseRequest({ isQuitting: true }))
  expect(nativeAnswers).toEqual(['cancel', 'close'])
})

it('sends an issue command revert before the first edit finishes writing', async () => {
  const firstWrite = Promise.withResolvers<void>()
  const writeIssueCommand = vi.fn((_args: { content: string }) => firstWrite.promise)
  vi.stubGlobal('api', {
    ...window.api,
    hooks: {
      readIssueCommand: () => Promise.resolve({ status: 'ok', localContent: 'old' }),
      writeIssueCommand
    }
  })
  const { result, unmount } = renderHook(() =>
    useRepositoryIssueCommand({
      repoId: 'repo-1',
      repoHostIdentity: 'local repo-1',
      selectedHostId: 'local'
    })
  )
  await settled(() => {})
  for (const draft of ['typed', 'old']) {
    await settled(() => {
      result.current.setIssueCommandDraft(draft)
      void result.current.commitIssueCommand()
    })
  }
  unmount()

  expect(writeIssueCommand.mock.calls.map(([args]) => args.content)).toEqual(['typed', 'old'])
  firstWrite.resolve()
})
