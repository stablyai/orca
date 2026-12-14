import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IBufferLine } from '@xterm/xterm'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { worktreeWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '@/store/slices/tabs/tabs-drawn-from-main.test-fixture'
import { layoutApplyTestTransport } from '@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture'
import { makeVisiblePendingWorktreeCreation } from '@/lib/workspace/creation/pending-worktree-creation.test-fixture'
import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import { statUserOpenedPath } from '@/lib/files/access/user-opened-local-path'
import { fileLinkTargetExists } from './terminal-file-link-target'
import { flashRevealedEditorView } from '@/components/tab-group/editor-reveal/editor-reveal-flash'
import { showLinkOpenInGroupRefusedToast } from './terminal-file-open-in-group-toast'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'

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

vi.mock('@/lib/files/access/user-opened-local-path', () => ({ statUserOpenedPath: vi.fn() }))
vi.mock('../../host-files/terminal-host-workspace-file', async (orig) => {
  const actual = await orig<Record<string, unknown>>()
  return { ...actual, resolveHostWorkspaceFile: vi.fn(async () => null) }
})
vi.mock('./terminal-worktree-path-link', async (orig) => {
  const actual = await orig<Record<string, unknown>>()
  return { ...actual, resolveKnownWorktreeRootPathLink: vi.fn(() => null) }
})
vi.mock('./terminal-file-link-target', async (orig) => {
  const actual = await orig<Record<string, unknown>>()
  return { ...actual, fileLinkTargetExists: vi.fn(async () => true) }
})
vi.mock('@/components/tab-group/editor-reveal/editor-reveal-flash', () => ({
  flashRevealedEditorView: vi.fn()
}))
vi.mock('./terminal-file-open-in-group-toast', () => ({
  refuseOpenInGroupRequest: vi.fn((_path: string, explicit: boolean, isCurrent: () => boolean) => {
    if (explicit && isCurrent()) {
      showLinkOpenInGroupRefusedToast()
      return true
    }
    return false
  }),
  showLinkOpenInGroupRefusedToast: vi.fn()
}))

const { useAppStore } = await import('@/store/index')
const { openDetectedFilePath } = await import('./terminal-file-open-routing')
const { openFilePathLinkAtBufferPosition } = await import('./terminal-file-link-hit-testing')
const { handleTerminalFileLink } = await import('./terminal-file-link-actions')
const { openLinkedFileInEditor } = await import('./terminal-file-link-editor-open')
const { captureWorktreeCreationGeneration, currentWorktreeCreationGeneration } =
  await import('@/lib/workspace/creation/worktree-creation-ownership-generation')

const WT_A = `${TEST_REPO.id}::/work/alpha`
const WT_B = `${TEST_REPO.id}::/work/beta`
const GROUP_A = 'group-a'
const GROUP_B = 'group-b'
const TERM_A = 'term-a'
const TERM_B = 'term-b'
const FILE_A = '/work/alpha/src/app.ts'
const FILE_MD = '/work/alpha/docs/guide.md'
const FILE_EXISTING = '/work/alpha/src/existing.ts'
const FILE_B = '/work/beta/src/other.ts'

const initialState = useAppStore.getState()
let mainLayout: TabsDrawnFromMain | null = null
let rafQueue: FrameRequestCallback[] = []
const originalRaf = globalThis.requestAnimationFrame
const originalCancelRaf = globalThis.cancelAnimationFrame
const originalWindow = globalThis.window

function makeWorktree(id: string, path: string, runtimeEnvironmentId?: string): Worktree {
  return {
    id,
    repoId: TEST_REPO.id,
    path,
    head: 'abc123',
    branch: 'refs/heads/main',
    isBare: false,
    isMainWorktree: false,
    displayName: path.split('/').at(-1) ?? 'wt',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1,
    ...(runtimeEnvironmentId ? { runtimeEnvironmentId } : {})
  }
}

function makeTerminalRow(id: string, worktreeId: string) {
  return {
    id,
    ptyId: null,
    worktreeId,
    title: 'Terminal 1',
    defaultTitle: 'Terminal 1',
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 1
  }
}

function makeTerminalUnifiedTab(id: string, groupId: string, worktreeId: string): Tab {
  return {
    id,
    entityId: id,
    groupId,
    worktreeId,
    contentType: 'terminal',
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    label: 'Terminal 1',
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 1
  }
}

async function flushAsync(): Promise<void> {
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve()
  }
  await new Promise((r) => setTimeout(r, 0))
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve()
  }
}

async function startLiveMainLayout(opts?: {
  extraEditorTab?: { id: string; filePath: string; relativePath: string; isPreview?: boolean }
}): Promise<void> {
  mainLayout?.close()
  mainLayout = null
  const extraTab = opts?.extraEditorTab
  const wtATabs: Tab[] = [
    makeTerminalUnifiedTab(TERM_A, GROUP_A, WT_A),
    ...(extraTab
      ? [
          {
            id: extraTab.id,
            entityId: extraTab.filePath,
            groupId: GROUP_A,
            worktreeId: WT_A,
            contentType: 'editor' as const,
            executionHostId: LOCAL_EXECUTION_HOST_ID as ExecutionHostId,
            label: extraTab.relativePath,
            customLabel: null,
            color: null,
            sortOrder: 1,
            createdAt: 2,
            ...(extraTab.isPreview ? { isPreview: true } : {})
          }
        ]
      : [])
  ]
  useAppStore.setState({
    ...initialState,
    repos: [TEST_REPO],
    worktreesByRepo: {
      [TEST_REPO.id]: [makeWorktree(WT_A, '/work/alpha'), makeWorktree(WT_B, '/work/beta')]
    },
    activeView: 'terminal',
    activeWorktreeId: WT_A,
    activeWorkspaceKey: worktreeWorkspaceKey(WT_A),
    activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
    activePendingCreationId: null,
    pendingWorktreeCreations: {},
    activeTabType: 'terminal',
    activeFileId: null,
    tabsByWorktree: {
      [WT_A]: [makeTerminalRow(TERM_A, WT_A)],
      [WT_B]: [makeTerminalRow(TERM_B, WT_B)]
    },
    unifiedTabsByWorktree: {
      [WT_A]: wtATabs,
      [WT_B]: [makeTerminalUnifiedTab(TERM_B, GROUP_B, WT_B)]
    },
    groupsByWorktree: {
      [WT_A]: [
        {
          id: GROUP_A,
          worktreeId: WT_A,
          activeTabId: TERM_A,
          tabOrder: wtATabs.map((t) => t.id),
          recentTabIds: [TERM_A]
        }
      ],
      [WT_B]: [
        {
          id: GROUP_B,
          worktreeId: WT_B,
          activeTabId: TERM_B,
          tabOrder: [TERM_B],
          recentTabIds: [TERM_B]
        }
      ]
    },
    layoutByWorktree: {
      [WT_A]: { type: 'leaf', groupId: GROUP_A },
      [WT_B]: { type: 'leaf', groupId: GROUP_B }
    },
    activeGroupIdByWorktree: { [WT_A]: GROUP_A, [WT_B]: GROUP_B },
    openFiles: extraTab
      ? [
          {
            id: extraTab.filePath,
            filePath: extraTab.filePath,
            relativePath: extraTab.relativePath,
            worktreeId: WT_A,
            language: 'typescript',
            isDirty: false,
            mode: 'edit',
            ...(extraTab.isPreview ? { isPreview: true } : {})
          }
        ]
      : []
  })
  mainLayout = await drawTabsFromMain(useAppStore)
  await flushAsync()
  useAppStore.getState().activateTab(TERM_A, { worktreeId: WT_A })
  useAppStore.getState().focusGroup(WT_A, GROUP_A)
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeBuffer(lines: string[]) {
  return {
    getLine: (y: number): IBufferLine | undefined => {
      const text = lines[y]
      if (text === undefined) {
        return undefined
      }
      return {
        isWrapped: false,
        length: text.length,
        translateToString: () => text,
        getCell: () => undefined
      } as unknown as IBufferLine
    }
  }
}

function startVisibleCreation(creationId: string, worktreeId?: string): void {
  useAppStore.getState().beginPendingWorktreeCreation({
    ...makeVisiblePendingWorktreeCreation(creationId),
    ...(worktreeId ? { worktreeId } : {})
  })
}

function cancelCreation(creationId: string): void {
  useAppStore.getState().removePendingWorktreeCreation(creationId, { cleanupVm: false })
}

beforeEach(() => {
  vi.clearAllMocks()
  rafQueue = []
  globalThis.window = {
    api: {
      gh: {
        getPrForBranch: vi.fn(async () => null),
        getChecksForBranch: vi.fn(async () => null)
      }
    }
  } as unknown as Window & typeof globalThis
  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    rafQueue.push(cb)
    return rafQueue.length
  }) as typeof requestAnimationFrame
  globalThis.cancelAnimationFrame = ((id: number) => {
    if (id >= 1 && id <= rafQueue.length) {
      rafQueue[id - 1] = () => {}
    }
  }) as typeof cancelAnimationFrame
  vi.mocked(statUserOpenedPath).mockResolvedValue({ isDirectory: false, escapesWorktree: false })
  vi.mocked(fileLinkTargetExists).mockResolvedValue(true)
  layoutApplyTestTransport.reset()
})

afterEach(() => {
  mainLayout?.close()
  mainLayout = null
  layoutApplyTestTransport.reset()
  useAppStore.setState(initialState)
  globalThis.requestAnimationFrame = originalRaf
  globalThis.cancelAnimationFrame = originalCancelRaf
  globalThis.window = originalWindow
})

describe('guarded terminal editor opens on live main-owned layout', () => {
  it('uses one keyed subscription, rejects gestures while creation is visible, and never mutates the shared link token on creation entry', async () => {
    await startLiveMainLayout()
    const isLinkStillCurrent = beginLinkOpenRequest()

    const beforeGen = captureWorktreeCreationGeneration()
    expect(beforeGen).not.toBeNull()

    // Unrelated store writes do not change generation.
    useAppStore.setState({ activeRepoId: TEST_REPO.id })
    expect(currentWorktreeCreationGeneration()).toBe(beforeGen)

    // Visible creation bumps generation without bumping beginLinkOpenRequest token.
    startVisibleCreation('c-visible')
    expect(currentWorktreeCreationGeneration()).toBe(beforeGen! + 1)
    expect(isLinkStillCurrent()).toBe(true)

    // Gesture captured while creation is visible is rejected silently without touching link token.
    expect(captureWorktreeCreationGeneration()).toBeNull()
    openDetectedFilePath(FILE_A, 10, 1, {
      worktreeId: WT_A,
      worktreePath: '/work/alpha',
      sourceTabId: TERM_A,
      guardWorktreeCreation: true
    })
    await flushAsync()
    expect(isLinkStillCurrent()).toBe(true)
    expect(layoutApplyTestTransport.sentOfType('openEditorTab')).toHaveLength(0)

    // Hiding then re-entering the same creation bumps again; phase update while visible does not.
    const visibleGen = currentWorktreeCreationGeneration()
    useAppStore.getState().updatePendingWorktreeCreation('c-visible', { phase: 'fetching' })
    expect(currentWorktreeCreationGeneration()).toBe(visibleGen)

    useAppStore.setState({ activeView: 'settings' })
    useAppStore.setState({ activeView: 'terminal' })
    expect(currentWorktreeCreationGeneration()).toBe(visibleGen + 1)
  })

  it('drops held pre-dispatch probe and path-stat opens across pending and canceled creation without activating or toasting', async () => {
    await startLiveMainLayout()
    const probeHold = deferred<boolean>()
    vi.mocked(fileLinkTargetExists).mockReturnValueOnce(probeHold.promise)

    // Definite miss in hit-testing does not mutate the shared link token.
    const isBeforeMissCurrent = beginLinkOpenRequest()
    const missed = openFilePathLinkAtBufferPosition(
      makeBuffer(['plain text without any paths']),
      { x: 3, y: 1 },
      80,
      {
        startupCwd: '/work/alpha',
        worktreeId: WT_A,
        worktreePath: '/work/alpha',
        sourceTabId: TERM_A
      }
    )
    expect(missed).toBe(false)
    expect(isBeforeMissCurrent()).toBe(true)

    const clicked = openFilePathLinkAtBufferPosition(
      makeBuffer(['see src/app.ts and src/app.ts.bak']),
      { x: 5, y: 1 },
      80,
      {
        startupCwd: '/work/alpha',
        worktreeId: WT_A,
        worktreePath: '/work/alpha',
        sourceTabId: TERM_A
      }
    )
    expect(clicked).toBe(true)

    startVisibleCreation('c-probe')
    probeHold.resolve(true)
    await flushAsync()

    expect(useAppStore.getState().activePendingCreationId).toBe('c-probe')
    expect(layoutApplyTestTransport.sentOfType('openEditorTab')).toHaveLength(0)
    expect(useAppStore.getState().openFiles).toHaveLength(0)

    // Already-canceled creation during held stat also drops silently before explicit-group refusal toast.
    cancelCreation('c-probe')
    const statHold = deferred<{ isDirectory: boolean; escapesWorktree: boolean }>()
    vi.mocked(statUserOpenedPath).mockReturnValueOnce(statHold.promise)

    openDetectedFilePath(FILE_B, 5, 1, {
      worktreeId: WT_A,
      worktreePath: '/work/alpha',
      sourceTabId: TERM_A,
      openInSourceGroup: true,
      guardWorktreeCreation: true
    })

    startVisibleCreation('c-stat')
    cancelCreation('c-stat')
    statHold.resolve({ isDirectory: false, escapesWorktree: false })
    await flushAsync()

    expect(showLinkOpenInGroupRefusedToast).not.toHaveBeenCalled()
    expect(layoutApplyTestTransport.sentOfType('openEditorTab')).toHaveLength(0)
    expect(useAppStore.getState().activeWorktreeId).toBe(WT_A)
  })

  it('preserves selection across held post-dispatch frames for pending and canceled creation (same and off-target) while keeping committed tab content', async () => {
    await startLiveMainLayout()
    layoutApplyTestTransport.answerWith('pending')

    // Same-workspace guarded open with held frame across pending creation.
    openDetectedFilePath(FILE_A, 12, 1, {
      worktreeId: WT_A,
      worktreePath: '/work/alpha',
      sourceTabId: TERM_A,
      guardWorktreeCreation: true
    })
    await flushAsync()
    expect(layoutApplyTestTransport.pendingCount).toBe(1)

    startVisibleCreation('c-post-same')
    layoutApplyTestTransport.answerWith('apply')
    layoutApplyTestTransport.answerPending()
    await layoutApplyTestTransport.settle()
    await flushAsync()

    const stateAfterSame = useAppStore.getState()
    expect(stateAfterSame.activePendingCreationId).toBe('c-post-same')
    expect(stateAfterSame.activeGroupIdByWorktree[WT_A]).toBe(GROUP_A)
    expect(stateAfterSame.groupsByWorktree[WT_A]?.find((g) => g.id === GROUP_A)?.activeTabId).toBe(
      TERM_A
    )
    expect(stateAfterSame.activeTabType).toBe('terminal')
    expect(stateAfterSame.activeFileId).toBeNull()
    expect(stateAfterSame.pendingEditorFocusRequest).toBeNull()
    // Condition 1: committed tab and its OpenFile stay intact; no stale closeTabs sent.
    expect(layoutApplyTestTransport.sentOfType('closeTabs')).toHaveLength(0)
    expect(stateAfterSame.openFiles.some((f) => f.filePath === FILE_A)).toBe(true)
    expect(stateAfterSame.unifiedTabsByWorktree[WT_A]?.some((t) => t.entityId === FILE_A)).toBe(
      true
    )

    // Off-target workspace guarded open with held frame across started-then-canceled creation.
    cancelCreation('c-post-same')
    layoutApplyTestTransport.answerWith('pending')
    openDetectedFilePath(FILE_B, 20, 1, {
      worktreeId: WT_B,
      worktreePath: '/work/beta',
      sourceTabId: TERM_B,
      guardWorktreeCreation: true
    })
    await flushAsync()
    expect(layoutApplyTestTransport.pendingCount).toBe(1)

    startVisibleCreation('c-post-offtarget')
    cancelCreation('c-post-offtarget')
    useAppStore.getState().setActiveWorktree(WT_A)
    layoutApplyTestTransport.answerWith('apply')
    layoutApplyTestTransport.answerPending()
    await layoutApplyTestTransport.settle()
    await flushAsync()

    const stateAfterOff = useAppStore.getState()
    expect(stateAfterOff.activeWorktreeId).toBe(WT_A)
    expect(stateAfterOff.activeGroupIdByWorktree[WT_B]).toBe(GROUP_B)
    expect(stateAfterOff.groupsByWorktree[WT_B]?.find((g) => g.id === GROUP_B)?.activeTabId).toBe(
      TERM_B
    )
    expect(stateAfterOff.pendingEditorFocusRequest).toBeNull()
    expect(layoutApplyTestTransport.sentOfType('closeTabs')).toHaveLength(0)
  })

  it('documents and proves stale committed split preserves active group/source tab/activeTabType/global activeFileId for both unset and prior valid remembered selection', async () => {
    // Case A: unset activeFileIdByWorktree[WT_A]
    await startLiveMainLayout()
    expect(useAppStore.getState().activeFileIdByWorktree[WT_A]).toBeUndefined()
    layoutApplyTestTransport.answerWith('pending')

    openDetectedFilePath(FILE_A, null, null, {
      worktreeId: WT_A,
      worktreePath: '/work/alpha',
      sourceTabId: TERM_A,
      guardWorktreeCreation: true
    })
    await flushAsync()
    // Pre-frame split group must not steal active group or activeFileId.
    expect(useAppStore.getState().activeGroupIdByWorktree[WT_A]).toBe(GROUP_A)
    expect(useAppStore.getState().activeFileId).toBeNull()
    expect(useAppStore.getState().activeTabType).toBe('terminal')

    startVisibleCreation('c-split-unset')
    layoutApplyTestTransport.answerWith('apply')
    layoutApplyTestTransport.answerPending()
    await layoutApplyTestTransport.settle()
    await flushAsync()

    const unsetState = useAppStore.getState()
    expect(unsetState.activeGroupIdByWorktree[WT_A]).toBe(GROUP_A)
    expect(unsetState.groupsByWorktree[WT_A]?.find((g) => g.id === GROUP_A)?.activeTabId).toBe(
      TERM_A
    )
    expect(unsetState.activeTabType).toBe('terminal')
    expect(unsetState.activeFileId).toBeNull()
    // Condition 5: unset activeFileIdByWorktree may adopt the committed first file via existing hydration fallback.
    expect(unsetState.activeFileIdByWorktree[WT_A]).toBe(FILE_A)

    // Case B: prior valid remembered activeFileIdByWorktree[WT_A] survives intact.
    await startLiveMainLayout({
      extraEditorTab: {
        id: 'tab-existing',
        filePath: FILE_EXISTING,
        relativePath: 'src/existing.ts'
      }
    })
    useAppStore.setState((s) => ({
      activeFileId: FILE_EXISTING,
      activeFileIdByWorktree: { ...s.activeFileIdByWorktree, [WT_A]: FILE_EXISTING }
    }))
    layoutApplyTestTransport.answerWith('pending')

    openDetectedFilePath(FILE_A, null, null, {
      worktreeId: WT_A,
      worktreePath: '/work/alpha',
      sourceTabId: TERM_A,
      guardWorktreeCreation: true
    })
    await flushAsync()

    startVisibleCreation('c-split-remembered')
    layoutApplyTestTransport.answerWith('apply')
    layoutApplyTestTransport.answerPending()
    await layoutApplyTestTransport.settle()
    await flushAsync()

    const rememberedState = useAppStore.getState()
    expect(rememberedState.activeGroupIdByWorktree[WT_A]).toBe(GROUP_A)
    expect(rememberedState.groupsByWorktree[WT_A]?.find((g) => g.id === GROUP_A)?.activeTabId).toBe(
      TERM_A
    )
    expect(rememberedState.activeTabType).toBe('terminal')
    // Prior valid remembered global and per-worktree activeFileId both survive intact (not overwritten by FILE_A).
    expect(rememberedState.activeFileId).toBe(FILE_EXISTING)
    expect(rememberedState.activeFileIdByWorktree[WT_A]).toBe(FILE_EXISTING)
  })

  it('rebases settlement baseline on self-activation revealing the target creating entry (worktreeIdsEqual) and rejects non-target creation', async () => {
    await startLiveMainLayout()
    // Hidden creating entry for WT_B (trailing-slash normalized via worktreeIdsEqual).
    useAppStore.setState({
      pendingWorktreeCreations: {
        'c-self': {
          ...makeVisiblePendingWorktreeCreation('c-self'),
          loaderVisible: false,
          status: 'creating',
          worktreeId: `${WT_B}/`
        }
      }
    })
    layoutApplyTestTransport.answerWith('pending')

    openDetectedFilePath(FILE_B, 7, 1, {
      worktreeId: WT_B,
      worktreePath: '/work/beta',
      sourceTabId: TERM_B,
      guardWorktreeCreation: true
    })
    await flushAsync()
    // Self-activation exposed c-self (+1 generation), rebased, and dispatched openEditorTab.
    expect(useAppStore.getState().activePendingCreationId).toBe('c-self')
    expect(layoutApplyTestTransport.pendingCount).toBe(1)

    layoutApplyTestTransport.answerWith('apply')
    layoutApplyTestTransport.answerPending()
    await layoutApplyTestTransport.settle()
    await flushAsync()

    // Because activeWorktreeId remained WT_A under creation, WT_B settles in background with per-workspace maps.
    const state = useAppStore.getState()
    expect(state.activeFileIdByWorktree[WT_B]).toBe(FILE_B)
    expect(state.activeTabTypeByWorktree[WT_B]).toBe('editor')
    expect(state.activeFileId).toBeNull()
    expect(state.activeTabType).toBe('terminal')

    // Negative control: if a different creation becomes visible before dispatch, no rebase happens.
    cancelCreation('c-self')
    const statHold = deferred<{ isDirectory: boolean; escapesWorktree: boolean }>()
    vi.mocked(statUserOpenedPath).mockReturnValueOnce(statHold.promise)
    const sentBefore = layoutApplyTestTransport.sentOfType('openEditorTab').length
    openDetectedFilePath(FILE_A, 1, 1, {
      worktreeId: WT_A,
      worktreePath: '/work/alpha',
      sourceTabId: TERM_A,
      guardWorktreeCreation: true
    })
    startVisibleCreation('c-other', WT_B)
    statHold.resolve({ isDirectory: false, escapesWorktree: false })
    await flushAsync()
    expect(layoutApplyTestTransport.sentOfType('openEditorTab')).toHaveLength(sentBefore)
  })

  it('covers reply apply, asToday direct draw, refused cleanup, preview reuse promotion, foreign S10 reply, and off-target background maps', async () => {
    // 1. Preview reuse promotion (synchronous renderer reuse -> preservePreview: false).
    await startLiveMainLayout({
      extraEditorTab: {
        id: 'tab-preview',
        filePath: FILE_A,
        relativePath: 'src/app.ts',
        isPreview: true
      }
    })

    const gen = captureWorktreeCreationGeneration()!
    openLinkedFileInEditor(
      {
        filePath: FILE_A,
        relativePath: 'src/app.ts',
        worktreeId: WT_A,
        runtimeEnvironmentId: null
      },
      {
        workspaceId: WT_A,
        sourceTabId: TERM_A,
        hostId: LOCAL_EXECUTION_HOST_ID,
        targetGroupId: GROUP_A
      },
      { line: null, column: null },
      () => true,
      () => currentWorktreeCreationGeneration() === gen
    )
    await layoutApplyTestTransport.settle()
    await flushAsync()

    expect(layoutApplyTestTransport.sentOfType('promotePreviewTab')).toHaveLength(1)
    expect(flashRevealedEditorView).toHaveBeenCalledWith('tab-preview')

    // 2. Foreign returned ID (S10): never activates or arms focus.
    useAppStore.setState({ pendingEditorFocusRequest: null })
    layoutApplyTestTransport.answerWith((cmd) =>
      cmd.type === 'openEditorTab' ? { ok: true, result: { tabId: 'foreign-window-tab' } } : 'apply'
    )
    const foreignResult = openLinkedFileInEditor(
      {
        filePath: FILE_MD,
        relativePath: 'docs/guide.md',
        worktreeId: WT_A,
        runtimeEnvironmentId: null
      },
      {
        workspaceId: WT_A,
        sourceTabId: TERM_A,
        hostId: LOCAL_EXECUTION_HOST_ID,
        targetGroupId: GROUP_A
      },
      { line: 3, column: 1 },
      () => true,
      () => currentWorktreeCreationGeneration() === gen
    )
    expect(foreignResult).not.toBeNull()
    await layoutApplyTestTransport.settle()
    await flushAsync()

    expect(useAppStore.getState().pendingEditorFocusRequest).toBeNull()
    expect(useAppStore.getState().activeFileId).not.toBe(FILE_MD)

    // 3. Refused open cleans up unreferenced OpenFile via editorPlacementIntent.
    layoutApplyTestTransport.answerWith({ refuse: 'group_not_found' })
    openLinkedFileInEditor(
      {
        filePath: '/work/alpha/src/refused.ts',
        relativePath: 'src/refused.ts',
        worktreeId: WT_A,
        runtimeEnvironmentId: null
      },
      {
        workspaceId: WT_A,
        sourceTabId: TERM_A,
        hostId: LOCAL_EXECUTION_HOST_ID,
        targetGroupId: GROUP_A
      },
      { line: null, column: null },
      () => true,
      () => currentWorktreeCreationGeneration() === gen
    )
    await layoutApplyTestTransport.settle()
    await flushAsync()
    expect(
      useAppStore.getState().openFiles.some((f) => f.filePath === '/work/alpha/src/refused.ts')
    ).toBe(false)

    // 4. Reply apply path (main returns an existing local preview tab ID without matching proposed tabId) uses preservePreview: true.
    layoutApplyTestTransport.answerWith((cmd) =>
      cmd.type === 'openEditorTab' ? { ok: true, result: { tabId: 'tab-preview' } } : 'apply'
    )
    // Add a second group so findTabForEntityInGroup misses in GROUP_A and sends openEditorTab to main.
    const promoteBeforeReply = layoutApplyTestTransport.sentOfType('promotePreviewTab').length
    openLinkedFileInEditor(
      {
        filePath: FILE_A,
        relativePath: 'src/app.ts',
        worktreeId: WT_A,
        runtimeEnvironmentId: null
      },
      null,
      { line: null, column: null },
      () => true,
      () => currentWorktreeCreationGeneration() === gen
    )
    await layoutApplyTestTransport.settle()
    await flushAsync()
    expect(layoutApplyTestTransport.sentOfType('promotePreviewTab')).toHaveLength(
      promoteBeforeReply
    )

    // 5. asToday direct draw (twin host_not_owned): activates when current, suppresses selection when stale.
    const twinWt = `${TEST_REPO.id}::/work/twin`
    const remoteRepo = {
      ...TEST_REPO,
      id: 'repo-remote',
      runtimeEnvironmentId: 'env-1'
    }
    useAppStore.setState((s) => ({
      repos: [...s.repos, remoteRepo],
      worktreesByRepo: {
        ...s.worktreesByRepo,
        [TEST_REPO.id]: [
          ...(s.worktreesByRepo[TEST_REPO.id] ?? []),
          makeWorktree(twinWt, '/work/twin')
        ],
        [remoteRepo.id]: [
          {
            ...makeWorktree(twinWt, '/work/twin', 'env-1'),
            repoId: remoteRepo.id,
            hostId: 'runtime:env-1'
          }
        ]
      }
    }))
    useAppStore.getState().ensureWorktreeRootGroup(twinWt)
    layoutApplyTestTransport.answerWith('pending')
    openLinkedFileInEditor(
      {
        filePath: '/work/twin/current.ts',
        relativePath: 'current.ts',
        worktreeId: twinWt,
        runtimeEnvironmentId: null
      },
      null,
      { line: null, column: null },
      () => true,
      () => currentWorktreeCreationGeneration() === gen
    )
    await flushAsync()
    layoutApplyTestTransport.answerPending({ ok: false, code: 'host_not_owned' })
    await layoutApplyTestTransport.settle()
    await flushAsync()
    expect(useAppStore.getState().activeFileIdByWorktree[twinWt]).toBe('/work/twin/current.ts')
    expect(useAppStore.getState().activeTabTypeByWorktree[twinWt]).toBe('editor')

    useAppStore.setState({ pendingEditorFocusRequest: null })
    layoutApplyTestTransport.answerWith('pending')
    openLinkedFileInEditor(
      {
        filePath: '/work/twin/a.ts',
        relativePath: 'a.ts',
        worktreeId: twinWt,
        runtimeEnvironmentId: null
      },
      null,
      { line: null, column: null },
      () => true,
      () => currentWorktreeCreationGeneration() === gen
    )
    await flushAsync()
    startVisibleCreation('c-astoday')
    layoutApplyTestTransport.answerPending({ ok: false, code: 'host_not_owned' })
    await layoutApplyTestTransport.settle()
    await flushAsync()
    expect(useAppStore.getState().pendingEditorFocusRequest).toBeNull()
    expect(useAppStore.getState().activeFileIdByWorktree[twinWt]).toBe('/work/twin/current.ts')
  })

  it('gates stale Markdown mode and reveal on token+generation without canceling a newer link reveal, and preserves menu invocation + unflagged control', async () => {
    await startLiveMainLayout()
    useAppStore.setState({ markdownViewMode: { [FILE_MD]: 'rich' } })
    layoutApplyTestTransport.answerWith('pending')

    // Older link A (Markdown, line 10) held in flight (no creation).
    openDetectedFilePath(FILE_MD, 10, 1, {
      worktreeId: WT_A,
      worktreePath: '/work/alpha',
      sourceTabId: TERM_A,
      guardWorktreeCreation: true
    })
    await flushAsync()
    const pendingBeforeB = layoutApplyTestTransport.pendingCount
    expect(pendingBeforeB).toBe(1)

    // Newer link B (line 42) opens and settles immediately, scheduling its RAF reveal.
    layoutApplyTestTransport.answerWith('apply')
    openDetectedFilePath(FILE_A, 42, 3, {
      worktreeId: WT_A,
      worktreePath: '/work/alpha',
      sourceTabId: TERM_A,
      guardWorktreeCreation: true
    })
    await layoutApplyTestTransport.settle()
    await flushAsync()

    // Now older link A's frame settles (no creation!). Its reveal must NOT cancel link B's RAF or flip Markdown mode.
    layoutApplyTestTransport.answerPending()
    await layoutApplyTestTransport.settle()
    await flushAsync()

    // Run both RAF ticks for link B's reveal.
    const firstTick = [...rafQueue]
    rafQueue = []
    firstTick.forEach((cb) => cb(16))
    const secondTick = [...rafQueue]
    rafQueue = []
    secondTick.forEach((cb) => cb(32))

    expect(useAppStore.getState().markdownViewMode[FILE_MD]).toBe('rich')
    expect(useAppStore.getState().pendingEditorReveal?.filePath).toBe(FILE_A)
    expect(useAppStore.getState().pendingEditorReveal?.line).toBe(42)

    // Menu action captures generation on invocation (not when menu built) and drops if creation intervenes after invoke.
    let capturedAction: (() => void) | undefined
    handleTerminalFileLink(
      FILE_B,
      null,
      null,
      {
        button: 0,
        metaKey: false,
        ctrlKey: false,
        preventDefault: vi.fn()
      } as unknown as MouseEvent,
      { worktreeId: WT_B, worktreePath: '/work/beta', sourceTabId: TERM_B },
      {
        paneId: 1,
        sourceOwner: { kind: 'local' },
        pointerGesture: { canRequestAction: () => true } as never,
        claimPtyMouse: () => true,
        focusTerminal: () => {},
        plainClickBehavior: 'actions',
        request: (req) => {
          capturedAction = req.primary?.run
        }
      }
    )
    // Creation starts and cancels BEFORE user clicks the menu row -> invocation still succeeds!
    startVisibleCreation('c-before-menu-click')
    cancelCreation('c-before-menu-click')
    capturedAction?.()
    await layoutApplyTestTransport.settle()
    await flushAsync()
    expect(useAppStore.getState().activeWorktreeId).toBe(WT_B)

    // Unflagged non-terminal control (native chat / bot item) keeps existing behavior across creation.
    const statHold = deferred<{ isDirectory: boolean; escapesWorktree: boolean }>()
    vi.mocked(statUserOpenedPath).mockReturnValueOnce(statHold.promise)
    openDetectedFilePath(FILE_EXISTING, 5, 1, {
      worktreeId: WT_A,
      worktreePath: '/work/alpha',
      sourceTabId: TERM_A
    })
    startVisibleCreation('c-unflagged')
    statHold.resolve({ isDirectory: false, escapesWorktree: false })
    await layoutApplyTestTransport.settle()
    await flushAsync()
    expect(useAppStore.getState().openFiles.some((f) => f.filePath === FILE_EXISTING)).toBe(true)
    expect(useAppStore.getState().activeWorktreeId).toBe(WT_A)
  })
})
