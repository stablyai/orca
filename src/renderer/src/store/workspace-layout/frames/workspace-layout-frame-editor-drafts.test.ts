// Proves layout-frame draft hydration invariants across window ownership moves (REVIEW-55988).

import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { LAYOUT_CACHE_ORACLE_ENV } from '../../../../../shared/workspace-layout/layout-cache-oracle-diff'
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
import { applyOpenFileToState } from '../../slices/editor/opening/open-file-apply'
import { NO_HELD_TABS } from './workspace-layout-frame-held-tabs'
import { beginPendingTab } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import {
  fullLayoutFrameBuildPatch,
  workspaceLayoutFrameBuildPatch,
  type LayoutFrameBuildHolds
} from '@/runtime/workspace-layout/frames/workspace-layout-frame-builds'
import { strandedDraftWorkspace } from '@/lib/editor/unsaved-files/stranded-draft-workspace'
import {
  markEditsDropped,
  unmarkDroppedEdits
} from '@/store/slices/editor/closing/edits-dropped-on-close'
import {
  holdsMovedEdit,
  noteUnsavedTextShown
} from '../../slices/editor/hydration/moved-project-edits'
import { createTestStore } from '../../testing/app-store-test-fixture'
import { MAIN_WINDOW_KEY } from '../../../../../shared/window-ownership/window-claims'
import * as ownership from '@/lib/workspace/ownership/window-ownership-identity'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import {
  isShownInAnotherWindow,
  layoutFrameSourceHolds
} from '@/runtime/workspace-layout/frames/layout-frame-source-holds'
import { LOCAL_LAYOUT_FRAMES } from '@/runtime/workspace-layout/frames/layout-frame-stream'
import { makeWorktree } from '../../slices/worktrees/worktree.test-fixture'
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
  readonly fromProjectMove?: true
}

function buildMainSession(files: readonly PersistedDraftSpec[]): WorkspaceSessionState {
  const openFiles: PersistedOpenFile[] = files.map((file) => ({
    filePath: file.filePath,
    relativePath: file.relativePath,
    worktreeId: WS_KEY,
    language: 'typescript',
    ...(file.readOnly ? { readOnly: true } : {}),
    ...(file.fromProjectMove ? { fromProjectMove: true } : {}),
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
function deliverRecordsUpdate(
  target: SimulatedWindow,
  nextSession: WorkspaceSessionState,
  holds = NO_HOLDS,
  filesInOtherWindows?: string[]
): void {
  const before = target.cache[WS_KEY]
  const next = { ...publishFromMainSession(nextSession), filesInOtherWindows }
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
    holds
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

  it('a text that came with a project move is still known as one in the window its tab moves to', () => {
    const win = createWindow('tab-window')
    const file = { filePath: FILE_A, relativePath: 'server.ts' }
    deliverOwnerTransfer(
      null,
      win,
      buildMainSession([{ ...file, dirtyDraftContent: 'moved', fromProjectMove: true }])
    )
    const { openFiles, editorDrafts } = win.store.getState()
    expect(openFiles.map((open) => holdsMovedEdit(open, editorDrafts))).toEqual([true])
  })

  it('keeps that knowledge when the window had the file open clean', () => {
    const win = createWindow('tab-window')
    const file = { filePath: FILE_A, relativePath: 'server.ts' }
    deliverOwnerTransfer(null, win, buildMainSession([file]))
    win.store.setState({ unifiedTabsByWorktree: {} })
    const moved = buildMainSession([{ ...file, dirtyDraftContent: 'moved', fromProjectMove: true }])
    win.store.setState(
      workspaceLayoutFrameBuildPatch(
        win.store.getState(),
        { [WS_KEY]: publishFromMainSession(moved) },
        [WS_KEY],
        { ...NO_HOLDS, draftsOnArrivalOnly: true }
      )
    )
    const { openFiles, editorDrafts } = win.store.getState()
    expect(openFiles.map((open) => holdsMovedEdit(open, editorDrafts))).toEqual([true])
  })

  it.each([
    [MAIN_WINDOW_KEY, undefined],
    ['tab-window', 'stored']
  ])(
    'takes the stored text of a file mirrored before the first frame unless this is the main window (%s)',
    (windowKey, text) => {
      vi.spyOn(ownership, 'currentWindowKey').mockReturnValue(windowKey)
      onTestFinished(() => void vi.restoreAllMocks())
      const win = createWindow(windowKey)
      const file = { filePath: FILE_A, relativePath: 'server.ts' }
      deliverOwnerTransfer(null, win, buildMainSession([file]))
      win.store.setState(({ openFiles }) => ({
        openFiles: openFiles.map((open) => ({ ...open, mirroredFromRuntimeSession: true }))
      }))
      const stored = buildMainSession([{ ...file, dirtyDraftContent: 'stored' }])
      win.store.setState(
        workspaceLayoutFrameBuildPatch(
          win.store.getState(),
          { [WS_KEY]: publishFromMainSession(stored) },
          [WS_KEY],
          { ...NO_HOLDS, draftsOnArrivalOnly: true }
        )
      )
      expect(win.store.getState().editorDrafts[FILE_A]).toBe(text)
    }
  )

  it("a paired server's later frame without the text leaves the text its tab arrived with", () => {
    const win = createWindow('tab-window')
    const file = { filePath: FILE_A, relativePath: 'server.ts' }
    deliverOwnerTransfer(null, win, buildMainSession([{ ...file, dirtyDraftContent: 'unsaved' }]))
    win.store.setState(
      workspaceLayoutFrameBuildPatch(
        win.store.getState(),
        { [WS_KEY]: publishFromMainSession(buildMainSession([file])) },
        [WS_KEY],
        { ...NO_HOLDS, draftsOnArrivalOnly: true }
      )
    )
    expect(win.store.getState().editorDrafts[FILE_A]).toBe('unsaved')
    expect(win.store.getState().openFiles.find((f) => f.id === FILE_A)?.isDirty).toBe(true)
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

  it('a file opened here while another window holds its tab takes the unsaved text the tab returns with', () => {
    const main = createWindow('main')
    const tabWindow = createWindow('tab-window')
    const sessionWith = (dirtyDraftContent: string): WorkspaceSessionState =>
      buildMainSession([
        {
          filePath: FILE_A,
          relativePath: 'server.ts',
          dirtyDraftContent,
          lastKnownDiskSignature: 'sig-1'
        }
      ])
    const openInMain = (): void => {
      main.store.setState((state) =>
        applyOpenFileToState(
          state,
          {
            filePath: FILE_A,
            relativePath: 'server.ts',
            worktreeId: WS_KEY,
            language: 'typescript',
            mode: 'edit'
          },
          undefined,
          {
            editorItemFileId: FILE_A,
            editorItemTargetGroupId: undefined,
            editorItemIsPreview: false,
            refused: false
          }
        )
      )
    }
    deliverOwnerTransfer(null, main, sessionWith('typed in main'))
    deliverOwnerTransfer(main, tabWindow, sessionWith('typed in main'))
    openInMain()
    expect(main.store.getState().openFiles.map((file) => file.isDirty)).toEqual([false])

    deliverOwnerTransfer(tabWindow, main, sessionWith('typed in main, then in the tab window'))
    expect(main.store.getState().editorDrafts[FILE_A]).toBe('typed in main, then in the tab window')
    expect(main.store.getState().openFiles.map((file) => file.isDirty)).toEqual([true])

    // Text typed here on such a record is this window's own and stays.
    deliverOwnerTransfer(main, tabWindow, sessionWith('typed in the tab window'))
    openInMain()
    main.store.getState().setEditorDraft(FILE_A, 'typed here')
    deliverOwnerTransfer(tabWindow, main, sessionWith('typed in the tab window'))
    expect(main.store.getState().editorDrafts[FILE_A]).toBe('typed here')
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

  // Another window or tab holds the text, or the user gave it up: only this window's copy goes.
  it.each([
    ['its workspace moved to another window', [FILE_A, FILE_B], [FILE_B], 'moved'],
    ['its split group moved to another window', [FILE_A, FILE_B], [FILE_B], 'split'],
    ['one of two tabs was closed', [FILE_A, FILE_B], [FILE_B], 'second-view'],
    ["it was closed with Don't Save", [FILE_A, FILE_B], [FILE_B], 'dropped']
  ] as const)(
    'keeps no copy of unsaved text after %s',
    (_name, before, after, variant?: string) => {
      const OTHER_WS = 'repo-b::/ws'
      const OTHER_VIEW = `${OTHER_WS}::${FILE_A}`
      const session = (paths: readonly string[]): WorkspaceSessionState => {
        const built = buildMainSession(
          paths.map((filePath) => ({ filePath, relativePath: filePath.slice('/ws/alpha/'.length) }))
        )
        if (variant !== 'split' || paths.length === 1) {
          return built
        }
        const [first, second] = built.unifiedTabs![WS_KEY]!
        const group = (id: string, tab: typeof first) => ({
          id,
          worktreeId: WS_KEY,
          activeTabId: tab!.id,
          tabOrder: [tab!.id]
        })
        return {
          ...built,
          unifiedTabs: { [WS_KEY]: [{ ...first!, groupId: 'grp-2' }, second!] },
          tabGroups: { [WS_KEY]: [group('grp-2', first), group('grp-1', second)] },
          tabGroupLayouts: {
            [WS_KEY]: {
              type: 'split',
              direction: 'horizontal',
              first: { type: 'leaf', groupId: 'grp-2' },
              second: { type: 'leaf', groupId: 'grp-1' }
            }
          }
        }
      }
      const win = createWindow('main')
      deliverOwnerTransfer(null, win, session(before))
      win.store.setState((state) => {
        const openFiles = state.openFiles.map((file) => ({
          ...file,
          runtimeEnvironmentId: 'env-1'
        }))
        if (variant !== 'second-view') {
          return { openFiles }
        }
        const tab = state.unifiedTabsByWorktree[WS_KEY]!.find((entry) => entry.entityId === FILE_A)!
        return {
          openFiles: [
            ...openFiles,
            {
              ...openFiles.find((file) => file.id === FILE_A)!,
              id: OTHER_VIEW,
              worktreeId: OTHER_WS
            }
          ],
          unifiedTabsByWorktree: {
            ...state.unifiedTabsByWorktree,
            [OTHER_WS]: [{ ...tab, id: 'tab-other', entityId: OTHER_VIEW, worktreeId: OTHER_WS }]
          }
        }
      })
      win.store.getState().setEditorDraft(FILE_A, 'typed here')
      win.store.getState().markFileDirty(FILE_A, true)
      if (variant === 'dropped') {
        markEditsDropped([FILE_A])
      }
      deliverRecordsUpdate(
        win,
        session(after),
        {
          ...NO_HOLDS,
          isShownInAnotherWindow: (_key, isFileElsewhere) =>
            variant === 'moved' || isFileElsewhere === true
        },
        variant === 'split' ? [FILE_A] : undefined
      )
      unmarkDroppedEdits()
      const state = win.store.getState()
      expect(state.openFiles.map((file) => file.id).toSorted()).toEqual(
        variant === 'second-view' ? [FILE_B, OTHER_VIEW].toSorted() : [FILE_B]
      )
      expect(state.editorDrafts[OTHER_VIEW]).toBe(
        variant === 'second-view' ? 'typed here' : undefined
      )
      expect(state.strandedEditorDrafts).toEqual({})
    }
  )

  it.each([
    ['this window owns', 'workspace-b', ['typed here']],
    ['another window owns', 'workspace-c', []]
  ] as const)(
    'recovers unsaved text of a direct SSH workspace %s once another client closed its tab',
    (_name, owner, recovered) => {
      vi.stubGlobal('window', { api: { ownership: { windowKey: 'workspace-b' } } })
      onTestFinished(() => {
        vi.unstubAllGlobals()
        setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
      })
      setWindowOwnershipSnapshot(
        { claims: [], ownerByWorkspace: { [`ssh:box|${WS_KEY}`]: owner } },
        { hydrated: true }
      )
      const win = createWindow('workspace-b')
      win.store.setState({
        repos: [
          {
            id: 'repo-a',
            path: '/ws/alpha',
            displayName: 'alpha',
            badgeColor: '#000',
            addedAt: 1,
            connectionId: 'box',
            executionHostId: 'ssh:box'
          }
        ],
        worktreesByRepo: {
          'repo-a': [
            makeWorktree({ id: WS_KEY, repoId: 'repo-a', path: '/ws/alpha', hostId: 'ssh:box' })
          ]
        }
      })
      const other = { filePath: FILE_B, relativePath: 'config.ts' }
      deliverOwnerTransfer(
        null,
        win,
        buildMainSession([{ filePath: FILE_A, relativePath: 'server.ts' }, other])
      )
      win.store.getState().setEditorDraft(FILE_A, 'typed here')
      win.store.getState().markFileDirty(FILE_A, true)
      deliverRecordsUpdate(
        win,
        buildMainSession([other]),
        layoutFrameSourceHolds(LOCAL_LAYOUT_FRAMES, win.store.getState(), new Map())
      )
      const state = win.store.getState()
      expect(state.openFiles.map((file) => file.id)).toEqual([FILE_B])
      expect((state.strandedEditorDrafts[WS_KEY] ?? []).map((f) => f.dirtyDraftContent)).toEqual(
        recovered
      )
    }
  )

  it.each([
    ['nobody has seen', null, ['moved']],
    ['a tab here has shown', 'here', []],
    ['another window may show', 'elsewhere', []],
    ['a pending tab will show', 'opening', []]
  ] as const)('recovers moved unsaved text %s once its tab is gone', (_name, seen, recovered) => {
    const win = createWindow('main')
    const id = `moved-${_name}`
    deliverOwnerTransfer(
      null,
      win,
      buildMainSession([{ filePath: FILE_B, relativePath: 'config.ts' }])
    )
    win.store.setState((state) => ({
      openFiles: [
        ...state.openFiles,
        {
          id,
          filePath: FILE_A,
          relativePath: 'server.ts',
          worktreeId: WS_KEY,
          language: 'typescript',
          mode: 'edit',
          isDirty: true,
          runtimeEnvironmentId: 'env-1',
          fromProjectMove: true
        }
      ],
      editorDrafts: { [id]: 'moved' }
    }))
    if (seen === 'here') {
      noteUnsavedTextShown(id)
    }
    const settle =
      seen === 'opening' ? beginPendingTab('opening', WS_KEY, id, { kind: 'open' }) : undefined
    try {
      vi.stubEnv(LAYOUT_CACHE_ORACLE_ENV, '1')
      const holds = { ...NO_HOLDS, isShownInAnotherWindow: () => seen === 'elsewhere' }
      for (const name of ['new.ts', 'another.ts']) {
        deliverRecordsUpdate(
          win,
          buildMainSession([
            { filePath: FILE_B, relativePath: 'config.ts' },
            { filePath: `/ws/alpha/${name}`, relativePath: name }
          ]),
          holds
        )
      }
    } finally {
      vi.unstubAllEnvs()
      settle?.(null)
    }
    const state = win.store.getState()
    expect((state.strandedEditorDrafts[WS_KEY] ?? []).map((f) => f.dirtyDraftContent)).toEqual(
      recovered
    )
    expect(state.openFiles.some((file) => file.id === id)).toBe(recovered.length === 0)
  })

  it.each([
    ['only it showed', [], ['typed here']],
    ['another window shows', [FILE_A], []]
  ] as const)(
    "reopens a popped-out group's unsaved text of a closed tab %s",
    (_name, filesInOtherWindows, recovered) => {
      const ownership = { windowKey: 'tab-window', windowKind: 'tab' }
      vi.stubGlobal('window', { api: { ownership } })
      onTestFinished(() => {
        vi.unstubAllGlobals()
        setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
      })
      const claim = {
        kind: 'group',
        hostId: 'local',
        workspaceKey: WS_KEY,
        groupId: 'grp-1'
      } as const
      setWindowOwnershipSnapshot(
        { claims: [{ windowKey: 'tab-window', claims: [claim] }], ownerByWorkspace: {} },
        { hydrated: true }
      )
      const win = createWindow('tab-window')
      win.store.setState({
        repos: [
          { id: 'repo-a', path: '/ws/alpha', displayName: 'a', badgeColor: '#000', addedAt: 1 }
        ],
        worktreesByRepo: {
          'repo-a': [
            makeWorktree({ id: WS_KEY, repoId: 'repo-a', path: '/ws/alpha', hostId: 'local' })
          ]
        }
      })
      const other = { filePath: FILE_B, relativePath: 'config.ts' }
      const closed = { filePath: FILE_A, relativePath: 'server.ts' }
      deliverOwnerTransfer(null, win, buildMainSession([closed, other]))
      win.store.getState().setEditorDraft(FILE_A, 'typed here')
      win.store.getState().markFileDirty(FILE_A, true)
      deliverRecordsUpdate(
        win,
        buildMainSession([other]),
        {
          ...NO_HOLDS,
          isShownInAnotherWindow: (key, isFileElsewhere) =>
            isShownInAnotherWindow(key, 'local', isFileElsewhere)
        },
        [...filesInOtherWindows]
      )
      const state = win.store.getState()
      const drafts = state.strandedEditorDrafts[WS_KEY] ?? []
      expect(drafts.map((draft) => draft.dirtyDraftContent)).toEqual(recovered)
      for (const draft of drafts) {
        const place = { worktreeId: WS_KEY, executionHostId: 'local' }
        expect(strandedDraftWorkspace(state, WS_KEY, draft)).toEqual(place)
        // The same text read from the saved session is the owner window's to reopen.
        expect(strandedDraftWorkspace(state, WS_KEY, { ...draft })).toBe('wait')
      }
    }
  )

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
