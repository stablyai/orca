// Proves layout-frame draft hydration invariants across window ownership moves (REVIEW-55988).

import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../../../shared/orca-profiles/constants'
import { loadWorkspaceLayoutWithoutReport } from '../../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { nameBasedLoadContext } from '../../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import {
  publishWorkspaceLayout,
  type PublishedWorkspaceLayout
} from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import {
  applyWorkspaceLayoutRecordChange,
  diffPublishedLayouts,
  indexPublishedLayout
} from '../../../../../shared/workspace-layout/published-layout/workspace-layout-records'
import type {
  PersistedOpenFile,
  WorkspaceSessionState
} from '../../../../../shared/workspace-session/workspace-session-state-types'
import { assertEditorBufferInvariant } from '../../slices/editor/buffers/editor-buffer-record-lifecycle'
import { NO_HELD_TABS } from './workspace-layout-frame-held-tabs'
import {
  fullLayoutFrameBuildPatch,
  workspaceLayoutFrameBuildPatch,
  type LayoutFrameBuildHolds
} from '@/runtime/workspace-layout/frames/workspace-layout-frame-builds'
import { createTestStore } from '../../testing/app-store-test-fixture'
import type { WorkspaceLayoutCache } from '../workspace-layout-cache'

const WS_KEY = 'repo-a::/ws/alpha'
const FILE_A = '/ws/alpha/server.ts'
const FILE_B = '/ws/alpha/config.ts'

const NO_HOLDS: LayoutFrameBuildHolds = {
  keepsTerminalLayout: () => false,
  newRowFields: () => null,
  held: NO_HELD_TABS,
  hidesHosted: 'desktopOnly'
}

type PersistedDraftSpec = {
  readonly filePath: string
  readonly relativePath: string
  readonly dirtyDraftContent?: string
  readonly lastKnownDiskSignature?: string
  readonly readOnly?: boolean
}

function buildMainSession(files: readonly PersistedDraftSpec[]): WorkspaceSessionState {
  const openFiles: PersistedOpenFile[] = files.map((file) => ({
    filePath: file.filePath,
    relativePath: file.relativePath,
    worktreeId: WS_KEY,
    language: 'typescript',
    ...(file.readOnly ? { readOnly: true } : {}),
    ...(file.dirtyDraftContent !== undefined ? { dirtyDraftContent: file.dirtyDraftContent } : {}),
    ...(file.lastKnownDiskSignature !== undefined
      ? { lastKnownDiskSignature: file.lastKnownDiskSignature }
      : {})
  }))
  const tabEntries = files.map((file, index) => ({
    id: `tab-file-${index}`,
    entityId: file.filePath,
    groupId: 'grp-1',
    worktreeId: WS_KEY,
    contentType: 'editor' as const,
    label: file.relativePath,
    customLabel: null,
    color: null,
    sortOrder: index,
    createdAt: 100 + index,
    lastFocusedAt: 100 + index
  }))
  return {
    ...getDefaultWorkspaceSession(),
    openFilesByWorktree: { [WS_KEY]: openFiles },
    unifiedTabs: { [WS_KEY]: tabEntries },
    tabGroups: {
      [WS_KEY]: [
        {
          id: 'grp-1',
          worktreeId: WS_KEY,
          activeTabId: tabEntries[0]?.id ?? null,
          tabOrder: tabEntries.map((tab) => tab.id)
        }
      ]
    },
    tabGroupLayouts: {
      [WS_KEY]: { type: 'leaf', groupId: 'grp-1' }
    }
  }
}

/** Publishes a workspace layout from main's stored session using the real loader + publisher. */
function publishFromMainSession(session: WorkspaceSessionState): PublishedWorkspaceLayout {
  const loaded = loadWorkspaceLayoutWithoutReport(
    LOCAL_EXECUTION_HOST_ID,
    session,
    nameBasedLoadContext()
  )
  const workspace = loaded.layout.workspaces[WS_KEY]!
  return publishWorkspaceLayout(
    workspace,
    LOCAL_EXECUTION_HOST_ID,
    loaded.desktopView.editorDrafts[WS_KEY]
  )
}

type SimulatedWindow = {
  readonly name: string
  readonly store: ReturnType<typeof createTestStore>
  cache: WorkspaceLayoutCache
  shown: Set<string>
}

function createWindow(name: string): SimulatedWindow {
  return {
    name,
    store: createTestStore(),
    cache: {},
    shown: new Set()
  }
}

/** Delivers an ownership transfer `layout` frame (new owner) or `removed` frame (old owner) and applies it. */
function deliverOwnerTransfer(
  from: SimulatedWindow | null,
  to: SimulatedWindow,
  session: WorkspaceSessionState
): void {
  const layout = publishFromMainSession(session)
  if (from && from !== to) {
    const nextFromCache = { ...from.cache }
    delete nextFromCache[WS_KEY]
    from.cache = nextFromCache
    from.shown.delete(WS_KEY)
    const removePatch = workspaceLayoutFrameBuildPatch(
      from.store.getState(),
      from.cache,
      [WS_KEY],
      NO_HOLDS
    )
    if (Object.keys(removePatch).length > 0) {
      from.store.setState(removePatch)
    }
    assertEditorBufferInvariant(from.store.getState())
  }
  to.cache = { ...to.cache, [WS_KEY]: layout }
  to.shown.delete(WS_KEY)
  const addPatch = fullLayoutFrameBuildPatch(to.store.getState(), to.cache, [WS_KEY], NO_HOLDS)
  if (Object.keys(addPatch).length > 0) {
    to.store.setState(addPatch)
  }
  to.shown.add(WS_KEY)
  assertEditorBufferInvariant(to.store.getState())
}

/** Delivers an incremental `records` frame diff (as WorkspaceLayoutStream does on a late main session write). */
function deliverRecordsUpdate(target: SimulatedWindow, nextSession: WorkspaceSessionState): void {
  const before = target.cache[WS_KEY]
  const next = publishFromMainSession(nextSession)
  const change = before
    ? diffPublishedLayouts(WS_KEY, indexPublishedLayout(before), indexPublishedLayout(next), next)
    : ({ key: WS_KEY, change: 'layout', layout: next } as const)
  if (!change) {
    return
  }
  const applied = applyWorkspaceLayoutRecordChange(before, change)
  if (!applied) {
    return
  }
  target.cache = { ...target.cache, [WS_KEY]: applied }
  const patch = workspaceLayoutFrameBuildPatch(
    target.store.getState(),
    target.cache,
    [WS_KEY],
    NO_HOLDS
  )
  if (Object.keys(patch).length > 0) {
    target.store.setState(patch)
  }
  assertEditorBufferInvariant(target.store.getState())
}

describe('layout-frame editor draft hydration across window moves', () => {
  it('a quick out-and-back move after saving clean does not resurrect a stale draft', () => {
    const winA = createWindow('main')
    const winB = createWindow('workspace-b')

    const dirtySession = buildMainSession([
      {
        filePath: FILE_A,
        relativePath: 'server.ts',
        dirtyDraftContent: 'unsaved v1',
        lastKnownDiskSignature: 'sig-1'
      }
    ])
    deliverOwnerTransfer(null, winA, dirtySession)
    expect(winA.store.getState().editorDrafts[FILE_A]).toBe('unsaved v1')
    expect(winA.store.getState().openFiles.find((f) => f.id === FILE_A)?.isDirty).toBe(true)

    // Move A -> B, save clean in B, then move B -> A.
    deliverOwnerTransfer(winA, winB, dirtySession)
    expect(winA.store.getState().openFiles).toHaveLength(0)
    expect(winA.store.getState().editorDrafts[FILE_A]).toBeUndefined()

    const cleanSession = buildMainSession([{ filePath: FILE_A, relativePath: 'server.ts' }])
    deliverOwnerTransfer(winB, winA, cleanSession)

    const fileInA = winA.store.getState().openFiles.find((f) => f.id === FILE_A)
    expect(fileInA?.isDirty).toBe(false)
    expect(winA.store.getState().editorDrafts[FILE_A]).toBeUndefined()
  })

  it('late frame draft updates from main apply to an untouched receiving window without clobbering local typing', () => {
    const winA = createWindow('main')
    const winB = createWindow('workspace-b')

    // Commit delivers v1 to winA, then a late editor-frame flush writes v2 + sig-2 to main.
    const commitSession = buildMainSession([
      {
        filePath: FILE_A,
        relativePath: 'server.ts',
        dirtyDraftContent: 'before-frame-flush v1',
        lastKnownDiskSignature: 'sig-1'
      }
    ])
    deliverOwnerTransfer(winB, winA, commitSession)
    expect(winA.store.getState().editorDrafts[FILE_A]).toBe('before-frame-flush v1')

    const lateSession = buildMainSession([
      {
        filePath: FILE_A,
        relativePath: 'server.ts',
        dirtyDraftContent: 'late-frame-flush v2',
        lastKnownDiskSignature: 'sig-2'
      }
    ])
    deliverRecordsUpdate(winA, lateSession)

    const adoptedFile = winA.store.getState().openFiles.find((f) => f.id === FILE_A)
    expect(winA.store.getState().editorDrafts[FILE_A]).toBe('late-frame-flush v2')
    expect(adoptedFile?.isDirty).toBe(true)
    expect(adoptedFile?.lastKnownDiskSignature).toBe('sig-2')

    // Once winA edits locally, a stale echo of an older save must not overwrite local typing.
    winA.store.getState().setEditorDraft(FILE_A, 'local-typing v3')
    deliverRecordsUpdate(winA, commitSession)
    expect(winA.store.getState().editorDrafts[FILE_A]).toBe('local-typing v3')
  })

  it('ABA local edit back to baseline text does not adopt a lagging echo of the intermediate keystroke', () => {
    const winA = createWindow('main')
    const winB = createWindow('workspace-b')

    const baseSession = buildMainSession([
      {
        filePath: FILE_A,
        relativePath: 'server.ts',
        dirtyDraftContent: 'abc',
        lastKnownDiskSignature: 'sig-1'
      }
    ])
    deliverOwnerTransfer(winB, winA, baseSession)
    expect(winA.store.getState().editorDrafts[FILE_A]).toBe('abc')

    // User types 'd' (debounced write of 'abcd' goes out), then backspaces back to 'abc' before echo arrives.
    winA.store.getState().setEditorDraft(FILE_A, 'abcd')
    winA.store.getState().setEditorDraft(FILE_A, 'abc')

    const laggingEchoSession = buildMainSession([
      {
        filePath: FILE_A,
        relativePath: 'server.ts',
        dirtyDraftContent: 'abcd',
        lastKnownDiskSignature: 'sig-1'
      }
    ])
    deliverRecordsUpdate(winA, laggingEchoSession)

    expect(winA.store.getState().editorDrafts[FILE_A]).toBe('abc')
  })

  it('lastKnownDiskSignature survives a window move so saving does not trigger a false conflict', () => {
    const winA = createWindow('main')
    const winB = createWindow('workspace-b')

    const initialSession = buildMainSession([
      {
        filePath: FILE_A,
        relativePath: 'server.ts',
        dirtyDraftContent: 'old edit',
        lastKnownDiskSignature: 'sig-old'
      }
    ])
    deliverOwnerTransfer(null, winA, initialSession)
    deliverOwnerTransfer(winA, winB, initialSession)

    // In winB, the file was saved (new disk signature) and then edited again.
    const savedThenEditedSession = buildMainSession([
      {
        filePath: FILE_A,
        relativePath: 'server.ts',
        dirtyDraftContent: 'edited after save',
        lastKnownDiskSignature: 'sig-after-save'
      }
    ])
    deliverOwnerTransfer(winB, winA, savedThenEditedSession)

    const fileInA = winA.store.getState().openFiles.find((f) => f.id === FILE_A)
    expect(fileInA?.isDirty).toBe(true)
    expect(winA.store.getState().editorDrafts[FILE_A]).toBe('edited after save')
    expect(fileInA?.lastKnownDiskSignature).toBe('sig-after-save')
  })

  it('invariant: after any sequence of moves across windows, each draft newest text and signature survives exactly once', () => {
    const windows = [createWindow('main'), createWindow('project'), createWindow('workspace')]
    const model: Record<string, { content?: string; sig?: string }> = {
      [FILE_A]: { content: 'a-1', sig: 'sig-a1' },
      [FILE_B]: {}
    }
    const buildCurrentSession = (): WorkspaceSessionState =>
      buildMainSession([
        {
          filePath: FILE_A,
          relativePath: 'server.ts',
          ...(model[FILE_A]!.content !== undefined
            ? {
                dirtyDraftContent: model[FILE_A]!.content,
                lastKnownDiskSignature: model[FILE_A]!.sig
              }
            : {})
        },
        {
          filePath: FILE_B,
          relativePath: 'config.ts',
          ...(model[FILE_B]!.content !== undefined
            ? {
                dirtyDraftContent: model[FILE_B]!.content,
                lastKnownDiskSignature: model[FILE_B]!.sig
              }
            : {})
        }
      ])

    const assertGlobalInvariant = (ownerIndex: number): void => {
      for (let i = 0; i < windows.length; i += 1) {
        const state = windows[i]!.store.getState()
        assertEditorBufferInvariant(state)
        for (const filePath of [FILE_A, FILE_B]) {
          const expected = model[filePath]!
          const openFile = state.openFiles.find((f) => f.id === filePath)
          if (i === ownerIndex) {
            expect(openFile).toBeDefined()
            expect(openFile?.isDirty).toBe(expected.content !== undefined)
            expect(state.editorDrafts[filePath]).toBe(expected.content)
            expect(openFile?.lastKnownDiskSignature).toBe(
              expected.content !== undefined ? expected.sig : undefined
            )
          } else {
            expect(openFile).toBeUndefined()
            expect(state.editorDrafts[filePath]).toBeUndefined()
          }
        }
      }
    }

    let owner = 0
    deliverOwnerTransfer(null, windows[owner]!, buildCurrentSession())
    assertGlobalInvariant(owner)

    const steps: (
      | { kind: 'move'; to: number }
      | { kind: 'edit'; file: string; content: string; sig: string }
      | { kind: 'save'; file: string }
      | { kind: 'late-frame'; file: string; content: string; sig: string }
    )[] = [
      { kind: 'move', to: 2 },
      { kind: 'edit', file: FILE_A, content: 'a-2', sig: 'sig-a2' },
      { kind: 'edit', file: FILE_B, content: 'b-1', sig: 'sig-b1' },
      { kind: 'move', to: 1 },
      { kind: 'late-frame', file: FILE_B, content: 'b-2-late', sig: 'sig-b2' },
      { kind: 'save', file: FILE_A },
      { kind: 'move', to: 0 },
      { kind: 'move', to: 2 },
      { kind: 'edit', file: FILE_A, content: 'a-3', sig: 'sig-a3' },
      { kind: 'save', file: FILE_B },
      { kind: 'move', to: 0 },
      { kind: 'late-frame', file: FILE_A, content: 'a-4-late', sig: 'sig-a4' },
      { kind: 'move', to: 1 },
      { kind: 'move', to: 0 }
    ]

    for (const step of steps) {
      if (step.kind === 'edit') {
        model[step.file] = { content: step.content, sig: step.sig }
        const w = windows[owner]!
        w.store.getState().setEditorDraft(step.file, step.content)
        w.store.getState().markFileDirty(step.file, true)
        w.store.getState().setLastKnownDiskSignature(step.file, step.sig)
      } else if (step.kind === 'save') {
        model[step.file] = {}
        const w = windows[owner]!
        w.store.getState().clearEditorDraft(step.file)
        w.store.getState().markFileDirty(step.file, false)
        w.store.getState().setLastKnownDiskSignature(step.file, undefined)
      } else if (step.kind === 'move') {
        deliverOwnerTransfer(windows[owner]!, windows[step.to]!, buildCurrentSession())
        owner = step.to
      } else if (step.kind === 'late-frame') {
        model[step.file] = { content: step.content, sig: step.sig }
        deliverRecordsUpdate(windows[owner]!, buildCurrentSession())
      }
      assertGlobalInvariant(owner)
    }
  })

  describe('a tab with unsaved text that the server closed', () => {
    const OTHER_WS = 'repo-b::/ws'
    const OTHER_VIEW = `${OTHER_WS}::${FILE_A}`

    function windowWithFiles(runtimeEnvironmentId?: string): SimulatedWindow {
      const win = createWindow('main')
      deliverOwnerTransfer(
        null,
        win,
        buildMainSession([
          { filePath: FILE_A, relativePath: 'server.ts' },
          { filePath: FILE_B, relativePath: 'config.ts' }
        ])
      )
      win.store.setState((state) => ({
        openFiles: state.openFiles.map((file) => ({ ...file, runtimeEnvironmentId }))
      }))
      return win
    }

    function windowWithUnsavedFile(runtimeEnvironmentId?: string): SimulatedWindow {
      const win = windowWithFiles(runtimeEnvironmentId)
      win.store.getState().setEditorDraft(FILE_A, 'typed here')
      win.store.getState().markFileDirty(FILE_A, true)
      return win
    }

    const closeOnServer = (win: SimulatedWindow): void =>
      deliverRecordsUpdate(win, buildMainSession([{ filePath: FILE_B, relativePath: 'config.ts' }]))

    it('keeps its text for a paired server, not for this computer or a workspace given up', () => {
      const paired = windowWithUnsavedFile('env-1')
      closeOnServer(paired)
      expect(paired.store.getState().openFiles.map((file) => file.id)).toEqual([FILE_B])
      expect(paired.store.getState().strandedEditorDrafts[WS_KEY]).toMatchObject([
        { filePath: FILE_A, dirtyDraftContent: 'typed here' }
      ])

      const local = windowWithUnsavedFile()
      closeOnServer(local)
      expect(local.store.getState().openFiles.map((file) => file.id)).toEqual([FILE_B])
      expect(local.store.getState().strandedEditorDrafts).toEqual({})

      const gaveUp = windowWithUnsavedFile('env-1')
      deliverOwnerTransfer(gaveUp, createWindow('other'), buildMainSession([]))
      expect(gaveUp.store.getState().openFiles).toEqual([])
      expect(gaveUp.store.getState().strandedEditorDrafts).toEqual({})
    })

    it('makes no copy while the file stays open in another workspace', () => {
      const win = windowWithFiles('env-1')
      win.store.setState((state) => ({
        openFiles: [
          ...state.openFiles,
          {
            ...state.openFiles.find((file) => file.id === FILE_A)!,
            id: OTHER_VIEW,
            worktreeId: OTHER_WS
          }
        ],
        unifiedTabsByWorktree: {
          ...state.unifiedTabsByWorktree,
          [OTHER_WS]: [
            {
              ...state.unifiedTabsByWorktree[WS_KEY]!.find((tab) => tab.entityId === FILE_A)!,
              id: 'tab-other',
              entityId: OTHER_VIEW,
              worktreeId: OTHER_WS
            }
          ]
        }
      }))
      win.store.getState().setEditorDraft(FILE_A, 'typed here')
      win.store.getState().markFileDirty(FILE_A, true)
      closeOnServer(win)
      const state = win.store.getState()
      expect(state.openFiles.map((file) => file.id).toSorted()).toEqual(
        [FILE_B, OTHER_VIEW].toSorted()
      )
      expect(state.openFiles.find((file) => file.id === OTHER_VIEW)?.isDirty).toBe(true)
      expect(state.editorDrafts[OTHER_VIEW]).toBe('typed here')
      expect(state.strandedEditorDrafts).toEqual({})
    })
  })

  it('REVIEW-56106: editing a non-frame file creates no baseline entry and closing/pruning removes stale baselines', () => {
    const winA = createWindow('main')
    // Editing a file that never arrived from a layout frame must not create an orphan baseline entry.
    winA.store.getState().setEditorDraft('/repo/local-only.ts', 'draft')
    expect(winA.store.getState().frameEditorDraftsByFileId['/repo/local-only.ts']).toBeUndefined()

    // Once a file arrives from a frame, closing it locally or receiving a frame without it removes its baseline.
    const session = buildMainSession([
      {
        filePath: FILE_A,
        relativePath: 'server.ts',
        dirtyDraftContent: 'abc',
        lastKnownDiskSignature: 'sig-1'
      }
    ])
    deliverOwnerTransfer(null, winA, session)
    expect(winA.store.getState().frameEditorDraftsByFileId[FILE_A]).toBeDefined()

    winA.store.getState().setEditorDraft(FILE_A, 'abcd')
    expect(winA.store.getState().frameEditorDraftsByFileId[FILE_A]?.locallyEdited).toBe(true)

    // Simulate local removal from openFiles before a frame arrives; the next frame prunes the orphan baseline.
    winA.store.setState({ openFiles: [] })
    deliverRecordsUpdate(winA, buildMainSession([]))
    expect(winA.store.getState().frameEditorDraftsByFileId[FILE_A]).toBeUndefined()
  })
})
