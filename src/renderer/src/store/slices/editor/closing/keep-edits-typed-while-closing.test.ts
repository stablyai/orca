import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import {
  followEditorPathMovesOfOtherWindows,
  holdMoveInOtherWindows
} from '@/lib/editor/file-operations/editor-path-move-in-other-windows'
import { remapOpenEditorTabsForPathChange } from '@/lib/editor/file-operations/remap-open-editor-tabs-for-path-change'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { layoutApplyTestTransport } from '@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture'
import { makeWorktree } from '../../worktrees/worktree.test-fixture'
import { attachEditorAutosaveController } from '@/components/editor/autosave/editor-autosave-controller'
import {
  createFakeEditorDisk,
  stubEditorWindowWithDisk,
  withLoadedBaselines
} from '@/components/editor/autosave/editor-autosave-controller-test-fixture'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { ORCA_EDITOR_QUIESCE_FILE_SAVES_EVENT } from '@/lib/editor/autosave/editor-autosave'
import { registerPendingEditorFlush } from '../buffers/editor-pending-flush'
import { bytesDocumentBoxes, bytesEditingViews } from '../buffers/editor-bytes-document-boxes'
import {
  editorBytesDocument,
  hasEditorBytesDraft,
  loadEditorBytes,
  setEditorBytesDraft
} from '@/components/editor/save/bytes/editor-bytes-documents'
import { captureEditorFileOperationProvenance } from '@/lib/editor/file-operations/editor-file-operation-provenance'
import { buildWorkspaceSessionPayload } from '@/lib/workspace/persistence/workspace-session'
import { editorPlacementIntent } from '../tabs/editor-placement-intent'
import { beginPendingTab } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { workspaceIdentityOf } from '#shared/window-ownership/window-claims'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '../../tabs/tabs-drawn-from-main.test-fixture'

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

const NOTE = '/repo/untitled.md'
const OTHER = '/repo/other.md'
const state = () => useAppStore.getState()
const note = () => state().openFiles.find((file) => file.filePath === NOTE)
const tabIds = () => (state().unifiedTabsByWorktree['wt-1'] ?? []).map((tab) => tab.id)

let main: TabsDrawnFromMain
let unregister = (): void => {}

async function openFilesOn(hostId: ExecutionHostId): Promise<void> {
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({
    worktreesByRepo: {
      'repo-1': [makeWorktree({ id: 'wt-1', repoId: 'repo-1', path: '/repo', hostId })]
    },
    activeWorktreeId: 'wt-1'
  })
  main = await drawTabsFromMain(useAppStore)
  for (const filePath of [NOTE, OTHER]) {
    void state().openFile(
      {
        filePath,
        relativePath: filePath.slice('/repo/'.length),
        worktreeId: 'wt-1',
        language: 'markdown',
        mode: 'edit',
        isUntitled: true,
        lastKnownDiskSignature: undefined
      },
      { preview: false }
    )
  }
  await main.settle()
}

beforeEach(() => openFilesOn('local'))

afterEach(() => {
  unregister()
  main.close()
  vi.useRealTimers()
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
  bytesDocumentBoxes.clear()
  bytesEditingViews.clear()
  vi.unstubAllGlobals()
})

/** As the rich view does: dirty at once, its text only when flushed. */
function typeInRichView(): void {
  const { id } = note()!
  state().markFileDirty(id, true)
  unregister = registerPendingEditorFlush(id, () => state().setEditorDraft(id, 'typed late'))
}

it.each([
  ['its tab', () => state().closeUnifiedTab(tabIds()[0])],
  ['its file', () => state().closeFile(note()!.id)],
  ['every tab', () => state().closeUnifiedTabs(tabIds())]
])('text typed while main closes %s comes back unsaved on reopen', async (_name, close) => {
  close()
  typeInRichView()
  await main.settle()
  expect(note()).toBeUndefined()

  expect(state().reopenClosedEditorTab('wt-1')).toBe(true)
  await main.settle()
  expect(note()?.isDirty).toBe(true)
  expect(state().editorDrafts[note()!.id]).toBe('typed late')
})

it('a discarding close keeps no text', async () => {
  state().closeUnifiedTab(tabIds()[0], { discardUnsavedDraft: true })
  typeInRichView()
  await main.settle()
  expect(note()).toBeUndefined()
  expect(state().editorBufferKept).toEqual({})
})

// Race: a tab picked while main closed a background tab lost the selection to the one shown before.
it('a tab picked while main closes a background tab stays shown', async () => {
  void state().openFile(
    {
      filePath: '/repo/third.md',
      relativePath: 'third.md',
      worktreeId: 'wt-1',
      language: 'markdown',
      mode: 'edit',
      isUntitled: true,
      lastKnownDiskSignature: undefined
    },
    { preview: false }
  )
  await main.settle()
  const [closing, picked, shown] = tabIds()
  const group = () => state().groupsByWorktree['wt-1'][0]
  expect(group().activeTabId).toBe(shown)

  layoutApplyTestTransport.answerWith((command) =>
    command.type === 'closeTabs' ? 'pending' : 'apply'
  )
  state().closeUnifiedTab(closing)
  state().activateTab(picked)
  layoutApplyTestTransport.answerWith('apply')
  layoutApplyTestTransport.answerPending()
  await main.settle()

  expect(group().tabOrder).toEqual([picked, shown])
  expect(group().activeTabId).toBe(picked)
})

async function closeNoteAndTypeLate(): Promise<void> {
  state().closeUnifiedTab(tabIds()[0])
  typeInRichView()
  await main.settle()
  expect(Object.values(state().editorBufferKept).map((kept) => kept.draft)).toEqual(['typed late'])
}

it('removing the workspace drops the kept text', async () => {
  await closeNoteAndTypeLate()
  state().purgeWorktreeTerminalState(['wt-2'])
  expect(Object.keys(state().editorBufferKept)).toHaveLength(1)
  state().purgeWorktreeTerminalState(['wt-1'])
  expect(state().editorBufferKept).toEqual({})
})

it('a file newly created at the same path does not get the kept text', async () => {
  await closeNoteAndTypeLate()
  const createFile = vi.fn(async () => {})
  vi.stubGlobal('window', { api: { fs: { pathExists: async () => false, createFile } } })
  await state().openBlankFileInActiveWorkspace('.md')
  await main.settle()

  expect(createFile).toHaveBeenCalledWith(expect.objectContaining({ filePath: NOTE }))
  expect(note()?.isDirty).toBe(false)
  expect(state().editorDrafts).toEqual({})
  expect(state().editorBufferKept).toEqual({})
})

// Data loss: another paired desktop renamed a file this computer hosts and this window dropped its unsaved text.
it.each([
  ['already handed over', true],
  ['still held by the rich view', false]
])('text %s is kept as a copy when another desktop renames the file', async (_name, handedOver) => {
  typeInRichView()
  if (handedOver) {
    state().setEditorDraft(note()!.id, 'typed late')
  }
  // The rename as the other desktop sends it: it never passes through this window's store.
  const reply = await layoutApplyTestTransport.call({
    command: {
      type: 'renameEditorFiles',
      workspace: 'wt-1',
      renames: [
        {
          fileId: NOTE,
          newFileId: 'editor:wt-1:local:%2Frepo%2Fplan.md',
          record: {
            fromFilePath: NOTE,
            file: { filePath: '/repo/plan.md', relativePath: 'plan.md', language: 'markdown' }
          }
        }
      ]
    }
  })
  expect(reply).toMatchObject({ ok: true })
  await main.settle()
  expect(state().openFiles.map((file) => file.filePath)).toEqual([OTHER, '/repo/plan.md'])
  expect(state().strandedEditorDrafts['wt-1']?.map((file) => file.dirtyDraftContent)).toEqual([
    'typed late'
  ])
})

const MOVE = {
  operationId: 'move-1',
  fromPath: NOTE,
  toPath: '/repo/plan.md',
  worktreeId: 'wt-1',
  worktreePath: '/repo',
  owner: { runtimeEnvironmentId: null, sshHostId: null, worktreeId: 'wt-1' }
}

// Data loss: a file renamed in the main window dropped the text typed in the file's own window.
it('text stays unsaved in its tab when another window of this computer renames the file', async () => {
  vi.stubGlobal('window', new EventTarget())
  const stopFollowing = followEditorPathMovesOfOtherWindows(() => {})
  const otherWindow = new BroadcastChannel('orca:editor-path-moves')
  typeInRichView()
  const [tabId] = tabIds()
  otherWindow.postMessage({ phase: 'started', move: MOVE })
  otherWindow.postMessage({ phase: 'moved', move: MOVE })
  await vi.waitFor(() => expect(note()).toBeUndefined())
  otherWindow.close()
  stopFollowing()

  const plan = state().openFiles.find((file) => file.filePath === '/repo/plan.md')
  expect(plan?.isDirty).toBe(true)
  expect(state().editorDrafts[plan!.id]).toBe('typed late')
  expect(state().unifiedTabsByWorktree['wt-1']?.find((tab) => tab.id === tabId)?.entityId).toBe(
    plan!.id
  )
})

// Race: an autosave under way in the file's own window wrote the old file again after the rename.
it.each([
  ['only after its own write of the file has landed', 'landed', 'held'],
  ['with a refusal when its own write of the file failed', 'failed', 'refused']
])('a window answers a rename %s', async (_name, outcome, answer) => {
  const events: string[] = []
  const window = new EventTarget()
  vi.stubGlobal('window', window)
  window.addEventListener(ORCA_EDITOR_QUIESCE_FILE_SAVES_EVENT, (event) => {
    if (event instanceof CustomEvent) {
      event.detail.claim()
      setImmediate(() => {
        events.push(`write ${outcome}`)
        if (outcome === 'failed') {
          event.detail.reject('disk full')
        } else {
          event.detail.resolve()
        }
      })
    }
  })
  const stopFollowing = followEditorPathMovesOfOtherWindows(() => {})
  const otherWindow = new BroadcastChannel('orca:editor-path-moves')
  const answered = new Promise<void>((resolve) => {
    otherWindow.onmessage = ({ data }) => {
      events.push(data.phase)
      resolve()
    }
  })
  otherWindow.postMessage({ phase: 'started', move: MOVE })
  await answered
  otherWindow.postMessage({ phase: 'failed', move: MOVE })
  otherWindow.close()
  stopFollowing()

  expect(events).toEqual([`write ${outcome}`, answer])
})

// Data loss: text stayed off the disk for good after another window's rename failed, or was written to the old path during it.
it('autosave waits for a rename in another window and resumes when it fails', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const disk = stubEditorWindowWithDisk(createFakeEditorDisk({ [NOTE]: 'before' }))
  useAppStore.setState({
    settings: {
      ...getDefaultSettings('/home/u'),
      editorAutoSave: true,
      editorAutoSaveDelayMs: 1000
    }
  })
  const detach = attachEditorAutosaveController(withLoadedBaselines(useAppStore, disk))
  const stopFollowing = followEditorPathMovesOfOtherWindows(() => {})
  const otherWindow = new BroadcastChannel('orca:editor-path-moves')
  const startMove = async (move: typeof MOVE): Promise<void> => {
    const held = Promise.withResolvers<void>()
    otherWindow.onmessage = () => held.resolve()
    otherWindow.postMessage({ phase: 'started', move })
    await held.promise
  }
  const { id } = note()!
  state().setEditorDraft(id, 'typed')
  state().markFileDirty(id, true)
  await startMove(MOVE)
  state().setEditorDraft(id, 'typed more')
  await vi.advanceTimersByTimeAsync(5000)
  expect(disk.files.get(NOTE)).toBe('before')

  otherWindow.postMessage({ phase: 'failed', move: MOVE })
  // Messages arrive in order, so this answer means the failure was handled.
  await startMove({ ...MOVE, operationId: 'move-2', fromPath: OTHER })
  await vi.advanceTimersByTimeAsync(5000)
  otherWindow.close()
  stopFollowing()
  detach()

  expect(disk.files.get(NOTE)).toBe('typed more')
  expect(note()?.isDirty).toBe(false)
})

it('a rename waits for the open window that shows the file, not for a closed one', async () => {
  const events: string[] = []
  vi.stubGlobal('window', {
    api: {
      ownership: {
        listOtherWindowTabs: async () => [
          { windowKey: 'main', isWindowOpen: false, filePath: NOTE },
          { windowKey: 'tab-2', isWindowOpen: true, filePath: OTHER },
          { windowKey: 'tab-1', isWindowOpen: true, filePath: NOTE }
        ]
      }
    }
  })
  const otherWindow = new BroadcastChannel('orca:editor-path-moves')
  otherWindow.onmessage = ({ data }) => {
    setImmediate(() => {
      events.push('tab-1 answers')
      otherWindow.postMessage({
        phase: 'held',
        operationId: data.move.operationId,
        windowKey: 'tab-1',
        renames: []
      })
    })
  }
  await holdMoveInOtherWindows(MOVE)
  events.push('rename')
  otherWindow.close()

  expect(events).toEqual(['tab-1 answers', 'rename'])
})

// Data loss: the file was renamed although the window with its unsaved text could not follow.
it('a rename does not go on when another window refuses or cannot be looked up', async () => {
  const listOtherWindowTabs = vi.fn(async () => [
    { windowKey: 'tab-1', isWindowOpen: true, filePath: NOTE }
  ])
  vi.stubGlobal('window', { api: { ownership: { listOtherWindowTabs } } })
  const otherWindow = new BroadcastChannel('orca:editor-path-moves')
  otherWindow.onmessage = ({ data }) =>
    otherWindow.postMessage({
      phase: 'refused',
      operationId: data.move.operationId,
      error: 'disk full'
    })
  await expect(holdMoveInOtherWindows(MOVE)).rejects.toThrow('disk full')
  otherWindow.close()

  listOtherWindowTabs.mockRejectedValue(new Error('backend gone'))
  expect(await holdMoveInOtherWindows(MOVE)).toBeNull()
})

// Data loss: main's saved tab kept the old path, or a second rename dropped the text the open window held.
it.each([
  ['main renames the tab of a closed window', 'local', false, 1],
  ['main leaves the tab to the open window that renames it', 'local', true, 0],
  ['main leaves an SSH tab to the open window that renames it', 'ssh:box', true, 0]
] as const)(
  '%s when only a record of the file is left here',
  async (_name, hostId, isWindowOpen, sent) => {
    main.close()
    await openFilesOn(hostId)
    const move = {
      ...MOVE,
      owner: { ...MOVE.owner, sshHostId: hostId === 'local' ? null : hostId }
    }
    const [noteTabId] = tabIds()
    setWindowOwnershipSnapshot(
      {
        claims: [],
        ownerByWorkspace: {},
        splitByWorkspace: { [`${hostId}|wt-1`]: [{ windowKey: 'tab-1', tabIds: [noteTabId] }] }
      },
      { hydrated: true }
    )
    useAppStore.setState({
      unifiedTabsByWorktree: {
        'wt-1': state().unifiedTabsByWorktree['wt-1'].filter((tab) => tab.id !== noteTabId)
      }
    })
    const listOtherWindowTabs = async () => [{ windowKey: 'tab-1', isWindowOpen, filePath: NOTE }]
    vi.stubGlobal('window', { api: { ownership: { listOtherWindowTabs } } })
    const otherWindow = new BroadcastChannel('orca:editor-path-moves')
    otherWindow.onmessage = ({ data }) => {
      if (isWindowOpen) {
        otherWindow.postMessage({
          phase: 'held',
          operationId: data.move.operationId,
          windowKey: 'tab-1',
          renames: [{ worktreeId: 'wt-1', fileId: NOTE }]
        })
      }
    }
    const renamedInOtherWindows = (await holdMoveInOtherWindows(move)) ?? undefined
    otherWindow.close()

    expect(remapOpenEditorTabsForPathChange({ ...move, renamedInOtherWindows })).toEqual({
      ok: true
    })
    await main.settle()
    expect(state().openFiles.map((file) => file.filePath)).toContain('/repo/plan.md')
    expect(layoutApplyTestTransport.sentOfType('renameEditorFiles')).toHaveLength(sent)
  }
)

it('preserves unsaved PDF/plugin bytes across workspace move, scoped restore, late close, and shown-elsewhere open', async () => {
  const PDF = '/repo/form.pdf'
  const WT2 = 'wt-2'
  useAppStore.setState({
    repos: [{ id: 'repo-1', path: '/repo', displayName: 'r', addedAt: 1, badgeColor: '' }],
    worktreesByRepo: {
      'repo-1': [
        makeWorktree({ id: 'wt-1', repoId: 'repo-1', path: '/repo', hostId: 'local' }),
        makeWorktree({ id: WT2, repoId: 'repo-1', path: '/repo-2', hostId: 'local' })
      ]
    }
  })
  void state().openFile(
    {
      filePath: PDF,
      relativePath: 'form.pdf',
      worktreeId: 'wt-1',
      language: 'plaintext',
      mode: 'edit'
    },
    { preview: false }
  )
  await main.settle()
  const pdf = () => state().openFiles.find((f) => f.filePath === PDF)!
  loadEditorBytes(pdf().id, { fileType: 'pdf', bytes: new Uint8Array([1]) }, 'base', undefined)
  setEditorBytesDraft(pdf().id, { fileType: 'pdf', bytes: new Uint8Array([7]) })

  // Place 8: scoped restore keeps local unsaved bytes without duplicating the file.
  const session = buildWorkspaceSessionPayload(state())
  state().hydrateEditorSession(session, {
    replaceWorkspaceKeys: ['wt-1'],
    additionalValidWorkspaceKeys: [],
    preserveActiveSelection: true
  })
  expect(state().openFiles.filter((f) => f.filePath === PDF)).toHaveLength(1)
  expect(pdf().isDirty).toBe(true)
  expect(editorBytesDocument(pdf().id)?.bytes[0]).toBe(7)

  // Place 3: layout-owner move plans without mutating boxes, then carries bytes when main's frame lands.
  const localHost: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
  const migration = {
    fileId: pdf().id,
    targetWorktreeId: WT2,
    targetRelativePath: PDF,
    targetExecutionHostId: localHost,
    targetRuntimeEnvironmentId: null,
    targetOperationProvenance: captureEditorFileOperationProvenance(state(), WT2, null, true)
  }
  const moved = state().reparentRestoredEditorFileOwner(migration)
  expect(moved.ok).toBe(true)
  await main.settle()
  const movedId = moved.ok ? moved.fileId : ''
  expect(hasEditorBytesDraft(movedId)).toBe(true)
  expect(editorBytesDocument(movedId)?.bytes[0]).toBe(7)

  // Place 10: shown-elsewhere placement keeps unsaved bytes open.
  const ws2Id = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, WT2)
  setWindowOwnershipSnapshot(
    { claims: [], ownerByWorkspace: { [ws2Id]: 'w2' } },
    { hydrated: true }
  )
  const intent = editorPlacementIntent(state, WT2)
  intent.register(movedId)
  const settle = beginPendingTab('proposed-pdf', WT2, movedId, { kind: 'open' })
  intent.finish(() => 'proposed-pdf')
  settle('other-window-tab')
  expect(state().openFiles.some((f) => f.id === movedId)).toBe(true)
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })

  // Place 9: bytes edited while a clean close is in flight survive into editorBufferKept and reopen.
  const LATE = '/repo/late.pdf'
  void state().openFile(
    {
      filePath: LATE,
      relativePath: 'late.pdf',
      worktreeId: 'wt-1',
      language: 'plaintext',
      mode: 'edit'
    },
    { preview: false }
  )
  await main.settle()
  const late = () => state().openFiles.find((f) => f.filePath === LATE)
  const lateId = late()!.id
  loadEditorBytes(lateId, { fileType: 'pdf', bytes: new Uint8Array([1]) }, 'base', undefined)
  state().closeUnifiedTab(
    state().unifiedTabsByWorktree['wt-1'].find((t) => t.entityId === lateId)!.id
  )
  setEditorBytesDraft(lateId, { fileType: 'pdf', bytes: new Uint8Array([9]) })
  await main.settle()
  expect(late()).toBeUndefined()
  expect(bytesDocumentBoxes.has(lateId)).toBe(true)

  expect(state().reopenClosedEditorTab('wt-1')).toBe(true)
  await main.settle()
  expect(late()?.isDirty).toBe(true)
  expect(editorBytesDocument(late()!.id)?.bytes[0]).toBe(9)
})
