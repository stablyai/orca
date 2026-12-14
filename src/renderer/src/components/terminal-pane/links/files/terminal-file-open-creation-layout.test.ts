import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IBufferLine } from '@xterm/xterm'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import { worktreeWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '@/store/slices/tabs/tabs-drawn-from-main.test-fixture'
import { makeTabGroup, makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { layoutApplyTestTransport } from '@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture'
import { makeVisiblePendingWorktreeCreation } from '@/lib/workspace/creation/pending-worktree-creation.test-fixture'
import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import { statUserOpenedPath } from '@/lib/files/access/user-opened-local-path'
import {
  resolveHostWorkspaceFile,
  type HostWorkspaceFile
} from '../../host-files/terminal-host-workspace-file'
import { fileLinkTargetExists } from './terminal-file-link-target'
import { flashRevealedEditorView } from '@/components/tab-group/editor-reveal/editor-reveal-flash'
import { showLinkOpenInGroupRefusedToast } from './terminal-file-open-in-group-toast'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { EditorOpenLinkIntent } from '@/store/slices/editor/types/editor-open-link-intent'
import type { LayoutApplyReply } from '../../../../../../shared/workspace-layout/workspace-layout-command-types'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (orig) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeRpcClientWithLayoutApply(await orig())
)
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (orig) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await orig())
)
vi.mock('@/lib/files/access/user-opened-local-path', () => ({ statUserOpenedPath: vi.fn() }))
vi.mock('../../host-files/terminal-host-workspace-file', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  resolveHostWorkspaceFile: vi.fn(async () => null)
}))
vi.mock('./terminal-worktree-path-link', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  resolveKnownWorktreeRootPathLink: vi.fn(() => null)
}))
vi.mock('./terminal-file-link-target', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  fileLinkTargetExists: vi.fn(async () => true)
}))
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
const { captureWorktreeCreationGeneration, isWorktreeCreationGenerationCurrent } =
  await import('@/lib/workspace/creation/worktree-creation-ownership-generation')

const WT_A = `${TEST_REPO.id}::/work/alpha`
const WT_B = `${TEST_REPO.id}::/work/beta`
const GROUP_A = 'group-a'
const GROUP_B = 'group-b'
const GROUP_FLOAT = 'group-float'
const TERM_A = 'term-a'
const TERM_B = 'term-b'
const TERM_FLOAT = 'term-float'
const FILE_A = '/work/alpha/src/app.ts'
const FILE_MD = '/work/alpha/docs/guide.md'
const FILE_EXISTING = '/work/alpha/src/existing.ts'
const FILE_B = '/work/beta/src/other.ts'
const FILE_FLOAT_1 = '/work/float/notes.ts'
const FILE_FLOAT_2 = '/work/float/menu.ts'
const FILE_FLOAT_IMG = '/work/float/shot.png'
const FILE_FLOAT_INFLIGHT = '/work/float/inflight.ts'

const initialState = useAppStore.getState()
let mainLayout: TabsDrawnFromMain | null = null
let rafQueue: FrameRequestCallback[] = []

const makeTerminalRow = (id: string, worktreeId: string) => ({
  id,
  ptyId: null,
  worktreeId,
  title: 'Terminal 1',
  defaultTitle: 'Terminal 1',
  customTitle: null,
  color: null,
  sortOrder: 0,
  createdAt: 1
})

async function flushAsync(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve()
  }
  await new Promise((r) => setTimeout(r, 0))
  for (let i = 0; i < 4; i += 1) {
    await Promise.resolve()
  }
}

async function settlePending(reply?: LayoutApplyReply): Promise<void> {
  if (!reply) {
    layoutApplyTestTransport.answerWith('apply')
  }
  layoutApplyTestTransport.answerPending(reply)
  await layoutApplyTestTransport.settle()
  await flushAsync()
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function makeBuffer(lines: string[]): { getLine(y: number): IBufferLine | undefined } {
  return {
    getLine: (y) => {
      const text = lines[y]
      if (text === undefined) {
        return undefined
      }
      return {
        isWrapped: false,
        length: text.length,
        translateToString: () => text,
        getCell: () => undefined
      }
    }
  }
}

function startCreation(id: string, worktreeId?: string): void {
  useAppStore.getState().beginPendingWorktreeCreation({
    ...makeVisiblePendingWorktreeCreation(id),
    ...(worktreeId ? { worktreeId } : {})
  })
}

function cancelCreation(id: string): void {
  useAppStore.getState().removePendingWorktreeCreation(id, { cleanupVm: false })
}

const makeWsTermTab = (id: string, groupId: string, worktreeId: string): Tab =>
  makeUnifiedTab({ id, groupId, worktreeId, executionHostId: LOCAL_EXECUTION_HOST_ID })

const makeWsGroup = (
  id: string,
  worktreeId: string,
  activeTabId: string,
  tabOrder = [activeTabId]
) => makeTabGroup({ id, worktreeId, activeTabId, tabOrder, recentTabIds: [activeTabId] })

async function setupLayout(
  extra?: { id: string; filePath: string; relativePath: string; isPreview?: boolean },
  opts?: { withFloating?: boolean }
): Promise<void> {
  mainLayout?.close()
  mainLayout = null
  const wtATabs: Tab[] = [
    makeWsTermTab(TERM_A, GROUP_A, WT_A),
    ...(extra
      ? [
          makeUnifiedTab({
            id: extra.id,
            entityId: extra.filePath,
            groupId: GROUP_A,
            worktreeId: WT_A,
            contentType: 'editor',
            executionHostId: LOCAL_EXECUTION_HOST_ID,
            label: extra.relativePath,
            sortOrder: 1,
            ...(extra.isPreview ? { isPreview: true } : {})
          })
        ]
      : [])
  ]
  const wtBTabs: Tab[] = [makeWsTermTab(TERM_B, GROUP_B, WT_B)]
  const floatTabs: Tab[] = opts?.withFloating
    ? [makeWsTermTab(TERM_FLOAT, GROUP_FLOAT, FLOATING_TERMINAL_WORKTREE_ID)]
    : []
  useAppStore.setState({
    ...initialState,
    repos: [TEST_REPO],
    worktreesByRepo: {
      [TEST_REPO.id]: [
        makeWorktree({ id: WT_A, repoId: TEST_REPO.id, path: '/work/alpha', displayName: 'alpha' }),
        makeWorktree({ id: WT_B, repoId: TEST_REPO.id, path: '/work/beta', displayName: 'beta' })
      ]
    },
    activeView: 'terminal',
    activeWorktreeId: WT_A,
    activeWorkspaceKey: worktreeWorkspaceKey(WT_A),
    activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
    activePendingCreationId: null,
    pendingWorktreeCreations: {},
    activeTabType: 'terminal',
    activeFileId: null,
    ...(opts?.withFloating
      ? { floatingWorkspacePanelOpen: true, floatingWorkspacePath: '/work/float' }
      : {}),
    tabsByWorktree: {
      [WT_A]: [makeTerminalRow(TERM_A, WT_A)],
      [WT_B]: [makeTerminalRow(TERM_B, WT_B)],
      ...(opts?.withFloating
        ? {
            [FLOATING_TERMINAL_WORKTREE_ID]: [
              makeTerminalRow(TERM_FLOAT, FLOATING_TERMINAL_WORKTREE_ID)
            ]
          }
        : {})
    },
    unifiedTabsByWorktree: {
      [WT_A]: wtATabs,
      [WT_B]: wtBTabs,
      ...(opts?.withFloating ? { [FLOATING_TERMINAL_WORKTREE_ID]: floatTabs } : {})
    },
    groupsByWorktree: {
      [WT_A]: [
        makeWsGroup(
          GROUP_A,
          WT_A,
          TERM_A,
          wtATabs.map((t) => t.id)
        )
      ],
      [WT_B]: [makeWsGroup(GROUP_B, WT_B, TERM_B)],
      ...(opts?.withFloating
        ? {
            [FLOATING_TERMINAL_WORKTREE_ID]: [
              makeWsGroup(GROUP_FLOAT, FLOATING_TERMINAL_WORKTREE_ID, TERM_FLOAT)
            ]
          }
        : {})
    },
    layoutByWorktree: {
      [WT_A]: { type: 'leaf', groupId: GROUP_A },
      [WT_B]: { type: 'leaf', groupId: GROUP_B },
      ...(opts?.withFloating
        ? { [FLOATING_TERMINAL_WORKTREE_ID]: { type: 'leaf', groupId: GROUP_FLOAT } }
        : {})
    },
    activeGroupIdByWorktree: {
      [WT_A]: GROUP_A,
      [WT_B]: GROUP_B,
      ...(opts?.withFloating ? { [FLOATING_TERMINAL_WORKTREE_ID]: GROUP_FLOAT } : {})
    },
    openFiles: extra
      ? [
          {
            id: extra.filePath,
            filePath: extra.filePath,
            relativePath: extra.relativePath,
            worktreeId: WT_A,
            language: 'typescript',
            isDirty: false,
            mode: 'edit',
            ...(extra.isPreview ? { isPreview: true } : {})
          }
        ]
      : []
  })
  mainLayout = await drawTabsFromMain(useAppStore)
  await flushAsync()
  useAppStore.getState().activateTab(TERM_A, { worktreeId: WT_A })
  useAppStore.getState().focusGroup(WT_A, GROUP_A)
}

function openFromTerminal(
  filePath: string,
  opts?: {
    worktreeId?: string
    line?: number | null
    column?: number | null
    openInSourceGroup?: boolean
    guardWorktreeCreation?: boolean
  }
): void {
  const worktreeId = opts?.worktreeId ?? WT_A
  const isB = worktreeId === WT_B
  openDetectedFilePath(filePath, opts?.line ?? null, opts?.column ?? null, {
    worktreeId,
    worktreePath: isB ? '/work/beta' : '/work/alpha',
    sourceTabId: isB ? TERM_B : TERM_A,
    openInSourceGroup: opts?.openInSourceGroup,
    guardWorktreeCreation: opts?.guardWorktreeCreation ?? true
  })
}

function openDirect(
  filePath: string,
  gen: number,
  opts?: { worktreeId?: string; intent?: EditorOpenLinkIntent | null; line?: number | null }
) {
  return openLinkedFileInEditor(
    {
      filePath,
      relativePath: filePath.split('/').slice(-2).join('/'),
      worktreeId: opts?.worktreeId ?? WT_A,
      runtimeEnvironmentId: null
    },
    opts?.intent ?? null,
    { line: opts?.line ?? null, column: opts?.line ? 1 : null },
    () => true,
    () => isWorktreeCreationGenerationCurrent(gen)
  )
}

function expectGroupPreserved(worktreeId: string, groupId: string, activeTabId: string): void {
  const s = useAppStore.getState()
  expect(s.activeGroupIdByWorktree[worktreeId]).toBe(groupId)
  expect(s.groupsByWorktree[worktreeId]?.find((g) => g.id === groupId)?.activeTabId).toBe(
    activeTabId
  )
}

function captureMenuPrimary(
  filePath: string,
  deps: { worktreeId: string; worktreePath: string; sourceTabId: string }
): (() => void) | undefined {
  let run: (() => void) | undefined
  const init: unknown = { button: 0, metaKey: false, ctrlKey: false, preventDefault: vi.fn() }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal MouseEvent fields read by isTerminalLinkActionActivation
  const event = init as MouseEvent
  handleTerminalFileLink(filePath, null, null, event, deps, {
    paneId: 1,
    sourceOwner: { kind: 'local' },
    pointerGesture: { dispose: () => {}, canRequestAction: () => true },
    claimPtyMouse: () => true,
    focusTerminal: () => {},
    plainClickBehavior: 'actions',
    request: (req) => {
      run = req.primary?.run
    }
  })
  return run
}

const openFromFloating = (filePath: string): void =>
  openDetectedFilePath(filePath, null, null, {
    worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
    worktreePath: '/work/float',
    sourceTabId: TERM_FLOAT,
    guardWorktreeCreation: true
  })

beforeEach(() => {
  vi.clearAllMocks()
  rafQueue = []
  vi.stubGlobal('window', {
    dispatchEvent: vi.fn(),
    api: {
      gh: { getPrForBranch: vi.fn(async () => null), getChecksForBranch: vi.fn(async () => null) }
    }
  })
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    rafQueue.push(cb)
    return rafQueue.length
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    if (id >= 1 && id <= rafQueue.length) {
      rafQueue[id - 1] = () => {}
    }
  })
  vi.mocked(statUserOpenedPath).mockResolvedValue({ isDirectory: false, escapesWorktree: false })
  vi.mocked(fileLinkTargetExists).mockResolvedValue(true)
  layoutApplyTestTransport.reset()
})

afterEach(() => {
  mainLayout?.close()
  mainLayout = null
  layoutApplyTestTransport.reset()
  useAppStore.setState(initialState)
  vi.unstubAllGlobals()
})

describe('guarded terminal editor opens on live main-owned layout', () => {
  it('tracks creation visibility transitions, rejects visible-creation gestures, and preserves link token', async () => {
    await setupLayout()
    const isLinkCurrent = beginLinkOpenRequest()

    const beforeGen = captureWorktreeCreationGeneration()
    expect(beforeGen).not.toBeNull()

    useAppStore.setState({ activeRepoId: TEST_REPO.id })
    expect(isWorktreeCreationGenerationCurrent(beforeGen!)).toBe(true)

    startCreation('c-vis')
    expect(isWorktreeCreationGenerationCurrent(beforeGen!)).toBe(false)
    expect(isLinkCurrent()).toBe(true)
    expect(captureWorktreeCreationGeneration()).toBeNull()

    openFromTerminal(FILE_A, { line: 10, column: 1 })
    await flushAsync()
    expect(isLinkCurrent()).toBe(true)
    expect(layoutApplyTestTransport.sentOfType('openEditorTab')).toHaveLength(0)

    // Phase update while visible does not bump; hide then re-enter bumps again.
    cancelCreation('c-vis')
    const afterCancelGen = captureWorktreeCreationGeneration()!
    expect(afterCancelGen).toBe(beforeGen! + 1)
    startCreation('c-vis-2')
    useAppStore.getState().updatePendingWorktreeCreation('c-vis-2', { phase: 'fetching' })
    cancelCreation('c-vis-2')
    expect(captureWorktreeCreationGeneration()).toBe(afterCancelGen + 1)

    startCreation('c-reenter')
    useAppStore.setState({ activeView: 'settings' })
    useAppStore.setState({ activeView: 'terminal' })
    cancelCreation('c-reenter')
    expect(captureWorktreeCreationGeneration()).toBe(afterCancelGen + 3)
  })

  it('drops held pre-dispatch probe and stat opens across pending and canceled creation without toasting', async () => {
    await setupLayout()
    const isBeforeMiss = beginLinkOpenRequest()
    const hitDeps = {
      startupCwd: '/work/alpha',
      worktreeId: WT_A,
      worktreePath: '/work/alpha',
      sourceTabId: TERM_A
    }
    expect(
      openFilePathLinkAtBufferPosition(makeBuffer(['plain text']), { x: 3, y: 1 }, 80, hitDeps)
    ).toBe(false)
    expect(isBeforeMiss()).toBe(true)

    const probeHold = deferred<boolean>()
    vi.mocked(fileLinkTargetExists).mockReturnValue(probeHold.promise)
    expect(
      openFilePathLinkAtBufferPosition(
        makeBuffer(['see src/my file.ts']),
        { x: 5, y: 1 },
        80,
        hitDeps
      )
    ).toBe(true)
    expect(fileLinkTargetExists).toHaveBeenCalled()
    expect(statUserOpenedPath).not.toHaveBeenCalled()
    startCreation('c-probe')
    probeHold.resolve(true)
    await flushAsync()
    vi.mocked(fileLinkTargetExists).mockResolvedValue(true)
    expect(statUserOpenedPath).not.toHaveBeenCalled()
    expect(useAppStore.getState().activePendingCreationId).toBe('c-probe')
    expect(layoutApplyTestTransport.sentOfType('openEditorTab')).toHaveLength(0)
    expect(useAppStore.getState().openFiles).toHaveLength(0)

    // Already-canceled creation during held cross-workspace resolution drops silently before explicit-group refusal toast.
    cancelCreation('c-probe')
    const crossWorkspaceFile: HostWorkspaceFile = {
      kind: 'host',
      worktreeId: WT_B,
      worktreePath: '/work/beta',
      absolutePath: FILE_B,
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      isDirectory: false
    }
    const hostHold = deferred<typeof crossWorkspaceFile>()
    vi.mocked(resolveHostWorkspaceFile).mockReturnValueOnce(hostHold.promise)
    openFromTerminal(FILE_B, { openInSourceGroup: true })
    startCreation('c-stat')
    cancelCreation('c-stat')
    hostHold.resolve(crossWorkspaceFile)
    await flushAsync()
    expect(showLinkOpenInGroupRefusedToast).not.toHaveBeenCalled()
    expect(layoutApplyTestTransport.sentOfType('openEditorTab')).toHaveLength(0)
    expect(useAppStore.getState().activeWorktreeId).toBe(WT_A)

    // Control: the same cross-workspace explicit-group open without creation genuinely refuses and toasts.
    vi.mocked(resolveHostWorkspaceFile).mockResolvedValueOnce(crossWorkspaceFile)
    openFromTerminal(FILE_B, { openInSourceGroup: true })
    await flushAsync()
    expect(showLinkOpenInGroupRefusedToast).toHaveBeenCalledTimes(1)
    expect(layoutApplyTestTransport.sentOfType('openEditorTab')).toHaveLength(0)
  })

  it('preserves foreground on held post-dispatch frames (pending & canceled, same & off-target) while keeping committed tab', async () => {
    await setupLayout()
    layoutApplyTestTransport.answerWith('pending')
    openFromTerminal(FILE_A, { line: 12, column: 1 })
    await flushAsync()
    expect(layoutApplyTestTransport.pendingCount).toBe(1)

    startCreation('c-post-same')
    await settlePending()
    const s1 = useAppStore.getState()
    expectGroupPreserved(WT_A, GROUP_A, TERM_A)
    expect(s1.activePendingCreationId).toBe('c-post-same')
    expect(s1.activeTabType).toBe('terminal')
    expect(s1.activeFileId).toBeNull()
    expect(s1.pendingEditorFocusRequest).toBeNull()
    expect(layoutApplyTestTransport.sentOfType('closeTabs')).toHaveLength(0)
    expect(s1.openFiles.some((f) => f.filePath === FILE_A)).toBe(true)
    expect(s1.unifiedTabsByWorktree[WT_A]?.some((t) => t.entityId === FILE_A)).toBe(true)

    cancelCreation('c-post-same')
    layoutApplyTestTransport.answerWith('pending')
    openFromTerminal(FILE_B, { worktreeId: WT_B, line: 20, column: 1 })
    await flushAsync()
    startCreation('c-post-off')
    cancelCreation('c-post-off')
    useAppStore.getState().setActiveWorktree(WT_A)
    await settlePending()
    const s2 = useAppStore.getState()
    expect(s2.activeWorktreeId).toBe(WT_A)
    expectGroupPreserved(WT_B, GROUP_B, TERM_B)
    expect(s2.pendingEditorFocusRequest).toBeNull()
    expect(layoutApplyTestTransport.sentOfType('closeTabs')).toHaveLength(0)
  })

  it.each([
    {
      label: 'unset remembered selection',
      existing: false,
      expectedGlobal: null,
      expectedWt: FILE_A
    },
    {
      label: 'prior valid remembered selection',
      existing: true,
      expectedGlobal: FILE_EXISTING,
      expectedWt: FILE_EXISTING
    }
  ])(
    'stale committed split preserves active group/tab/surface for $label',
    async ({ existing, expectedGlobal, expectedWt }) => {
      await setupLayout(
        existing
          ? { id: 'tab-existing', filePath: FILE_EXISTING, relativePath: 'src/existing.ts' }
          : undefined
      )
      if (existing) {
        useAppStore.setState((s) => ({
          activeFileId: FILE_EXISTING,
          activeFileIdByWorktree: { ...s.activeFileIdByWorktree, [WT_A]: FILE_EXISTING }
        }))
      }
      layoutApplyTestTransport.answerWith('pending')
      openFromTerminal(FILE_A)
      await flushAsync()
      expectGroupPreserved(WT_A, GROUP_A, TERM_A)
      expect(useAppStore.getState().activeFileId).toBe(expectedGlobal)

      startCreation(`c-split-${existing ? 'prior' : 'unset'}`)
      await settlePending()
      const s = useAppStore.getState()
      expectGroupPreserved(WT_A, GROUP_A, TERM_A)
      expect(s.activeTabType).toBe('terminal')
      expect(s.activeFileId).toBe(expectedGlobal)
      expect(s.activeFileIdByWorktree[WT_A]).toBe(expectedWt)
    }
  )

  it('rebases on self-activation revealing target creating entry (worktreeIdsEqual) and rejects non-target creation', async () => {
    await setupLayout()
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
    openFromTerminal(FILE_B, { worktreeId: WT_B, line: 7, column: 1 })
    await flushAsync()
    expect(useAppStore.getState().activePendingCreationId).toBe('c-self')
    expect(layoutApplyTestTransport.pendingCount).toBe(1)

    await settlePending()
    const s = useAppStore.getState()
    expect(s.activeFileIdByWorktree[WT_B]).toBe(FILE_B)
    expect(s.activeTabTypeByWorktree[WT_B]).toBe('editor')
    expect(s.activeFileId).toBeNull()
    expect(s.activeTabType).toBe('terminal')

    // Non-target creation does not rebase.
    cancelCreation('c-self')
    const statHold = deferred<{ isDirectory: boolean; escapesWorktree: boolean }>()
    vi.mocked(statUserOpenedPath).mockReturnValueOnce(statHold.promise)
    const sentBefore = layoutApplyTestTransport.sentOfType('openEditorTab').length
    openFromTerminal(FILE_A, { line: 1, column: 1 })
    startCreation('c-other', WT_B)
    statHold.resolve({ isDirectory: false, escapesWorktree: false })
    await flushAsync()
    expect(layoutApplyTestTransport.sentOfType('openEditorTab')).toHaveLength(sentBefore)
  })

  it('covers sync preview reuse, foreign reply, refused cleanup, reply apply, and asToday direct draw', async () => {
    await setupLayout({
      id: 'tab-preview',
      filePath: FILE_A,
      relativePath: 'src/app.ts',
      isPreview: true
    })
    const gen = captureWorktreeCreationGeneration()!
    const groupAIntent: EditorOpenLinkIntent = {
      workspaceId: WT_A,
      sourceTabId: TERM_A,
      hostId: LOCAL_EXECUTION_HOST_ID,
      targetGroupId: GROUP_A
    }

    // 1. Synchronous renderer reuse promotes preview + flashes.
    openDirect(FILE_A, gen, { intent: groupAIntent })
    await layoutApplyTestTransport.settle()
    await flushAsync()
    expect(layoutApplyTestTransport.sentOfType('promotePreviewTab')).toHaveLength(1)
    expect(flashRevealedEditorView).toHaveBeenCalledWith('tab-preview')

    // 2. Foreign S10 returned ID never arms focus or activates.
    useAppStore.setState({ pendingEditorFocusRequest: null })
    layoutApplyTestTransport.answerWith((cmd) =>
      cmd.type === 'openEditorTab' ? { ok: true, result: { tabId: 'foreign-window-tab' } } : 'apply'
    )
    expect(openDirect(FILE_MD, gen, { intent: groupAIntent, line: 3 })).not.toBeNull()
    await layoutApplyTestTransport.settle()
    await flushAsync()
    expect(useAppStore.getState().pendingEditorFocusRequest).toBeNull()
    expect(useAppStore.getState().activeFileId).not.toBe(FILE_MD)

    // 3. Refused open cleans up unreferenced OpenFile.
    layoutApplyTestTransport.answerWith({ refuse: 'group_not_found' })
    openDirect('/work/alpha/src/refused.ts', gen, { intent: groupAIntent })
    await layoutApplyTestTransport.settle()
    await flushAsync()
    expect(useAppStore.getState().openFiles.some((f) => f.filePath.endsWith('refused.ts'))).toBe(
      false
    )

    // 4. Reply apply: genuinely pending openEditorTab resolves to an unpromoted preview tab in another group with preservePreview: true.
    await setupLayout({
      id: 'tab-preview-reply',
      filePath: FILE_EXISTING,
      relativePath: 'src/existing.ts',
      isPreview: true
    })
    layoutApplyTestTransport.answerWith('apply')
    openFromTerminal(FILE_A)
    await layoutApplyTestTransport.settle()
    await flushAsync()
    expect(useAppStore.getState().activeGroupIdByWorktree[WT_A]).not.toBe(GROUP_A)

    const replyGen = captureWorktreeCreationGeneration()!
    const openSentBefore = layoutApplyTestTransport.sentOfType('openEditorTab').length
    const promoteBefore = layoutApplyTestTransport.sentOfType('promotePreviewTab').length
    layoutApplyTestTransport.answerWith((cmd) =>
      cmd.type === 'openEditorTab' ? { ok: true, result: { tabId: 'tab-preview-reply' } } : 'apply'
    )
    openDirect(FILE_EXISTING, replyGen)
    await layoutApplyTestTransport.settle()
    await flushAsync()
    expect(layoutApplyTestTransport.sentOfType('openEditorTab')).toHaveLength(openSentBefore + 1)
    expect(layoutApplyTestTransport.sentOfType('promotePreviewTab')).toHaveLength(promoteBefore)
    expect(
      useAppStore.getState().unifiedTabsByWorktree[WT_A]?.find((t) => t.id === 'tab-preview-reply')
        ?.isPreview
    ).toBe(true)
    expectGroupPreserved(WT_A, GROUP_A, 'tab-preview-reply')

    // 5. asToday direct draw (twin host_not_owned): activates when current, suppresses when stale.
    const twinWt = `${TEST_REPO.id}::/work/twin`
    const remoteRepo = { ...TEST_REPO, id: 'repo-remote', runtimeEnvironmentId: 'env-1' }
    useAppStore.setState((s) => ({
      repos: [...s.repos, remoteRepo],
      worktreesByRepo: {
        ...s.worktreesByRepo,
        [TEST_REPO.id]: [
          ...(s.worktreesByRepo[TEST_REPO.id] ?? []),
          makeWorktree({ id: twinWt, repoId: TEST_REPO.id, path: '/work/twin' })
        ],
        [remoteRepo.id]: [
          makeWorktree({
            id: twinWt,
            repoId: remoteRepo.id,
            path: '/work/twin',
            hostId: 'runtime:env-1'
          })
        ]
      }
    }))
    useAppStore.getState().ensureWorktreeRootGroup(twinWt)
    layoutApplyTestTransport.answerWith('pending')
    openDirect('/work/twin/current.ts', gen, { worktreeId: twinWt })
    await flushAsync()
    await settlePending({ ok: false, code: 'host_not_owned' })
    expect(useAppStore.getState().activeFileIdByWorktree[twinWt]).toBe('/work/twin/current.ts')
    expect(useAppStore.getState().activeTabTypeByWorktree[twinWt]).toBe('editor')

    useAppStore.setState({ pendingEditorFocusRequest: null })
    layoutApplyTestTransport.answerWith('pending')
    openDirect('/work/twin/stale.ts', gen, { worktreeId: twinWt })
    await flushAsync()
    startCreation('c-astoday')
    await settlePending({ ok: false, code: 'host_not_owned' })
    expect(useAppStore.getState().pendingEditorFocusRequest).toBeNull()
    expect(useAppStore.getState().activeFileIdByWorktree[twinWt]).toBe('/work/twin/current.ts')
  })

  it('gates Markdown mode/reveal without canceling newer reveal, preserves menu capture and unflagged control', async () => {
    await setupLayout()
    useAppStore.setState({ markdownViewMode: { [FILE_MD]: 'rich' } })
    layoutApplyTestTransport.answerWith('pending')
    openFromTerminal(FILE_MD, { line: 10, column: 1 })
    await flushAsync()

    layoutApplyTestTransport.answerWith('apply')
    openFromTerminal(FILE_A, { line: 42, column: 3 })
    await layoutApplyTestTransport.settle()
    await flushAsync()

    // Older link settles with no creation: must not flip Markdown mode or cancel newer link's RAF.
    await settlePending()
    for (const ts of [16, 32]) {
      const tick = rafQueue.splice(0)
      tick.forEach((cb) => cb(ts))
    }
    expect(useAppStore.getState().markdownViewMode[FILE_MD]).toBe('rich')
    expect(useAppStore.getState().pendingEditorReveal?.filePath).toBe(FILE_A)
    expect(useAppStore.getState().pendingEditorReveal?.line).toBe(42)

    // Menu captures generation on invocation (not when menu built).
    const runMenuPrimary = captureMenuPrimary(FILE_B, {
      worktreeId: WT_B,
      worktreePath: '/work/beta',
      sourceTabId: TERM_B
    })
    startCreation('c-before-menu')
    cancelCreation('c-before-menu')
    runMenuPrimary?.()
    await layoutApplyTestTransport.settle()
    await flushAsync()
    expect(useAppStore.getState().activeWorktreeId).toBe(WT_B)

    // Unflagged non-terminal control stays unchanged across creation.
    const statHold = deferred<{ isDirectory: boolean; escapesWorktree: boolean }>()
    vi.mocked(statUserOpenedPath).mockReturnValueOnce(statHold.promise)
    openFromTerminal(FILE_EXISTING, { line: 5, column: 1, guardWorktreeCreation: false })
    startCreation('c-unflagged')
    statHold.resolve({ isDirectory: false, escapesWorktree: false })
    await layoutApplyTestTransport.settle()
    await flushAsync()
    expect(useAppStore.getState().openFiles.some((f) => f.filePath === FILE_EXISTING)).toBe(true)
    expect(useAppStore.getState().activeWorktreeId).toBe(WT_A)
  })

  it('keeps floating terminal links, menus, recent images, and in-flight opens usable during visible creation while isolating main-pane creation and guarding cross-workspace routes', async () => {
    await setupLayout(undefined, { withFloating: true })
    startCreation('c-float-visible')
    const floatDeps = {
      startupCwd: '/work/float',
      worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
      worktreePath: '/work/float',
      sourceTabId: TERM_FLOAT
    }

    // Covered main-pane terminal click is still rejected during visible creation.
    expect(
      openFilePathLinkAtBufferPosition(makeBuffer(['see src/app.ts']), { x: 5, y: 1 }, 80, {
        startupCwd: '/work/alpha',
        worktreeId: WT_A,
        worktreePath: '/work/alpha',
        sourceTabId: TERM_A
      })
    ).toBe(false)

    const activeFloatPath = () => {
      const st = useAppStore.getState()
      const id = st.activeFileIdByWorktree[FLOATING_TERMINAL_WORKTREE_ID]
      return st.openFiles.find((f) => f.id === id)?.filePath
    }

    // 1. Direct click in uncovered floating panel opens inside floating panel during creating state.
    expect(
      openFilePathLinkAtBufferPosition(makeBuffer(['see notes.ts']), { x: 5, y: 1 }, 80, floatDeps)
    ).toBe(true)
    await layoutApplyTestTransport.settle()
    await flushAsync()
    let s = useAppStore.getState()
    expect(activeFloatPath()).toBe(FILE_FLOAT_1)
    expect(s.activeTabTypeByWorktree[FLOATING_TERMINAL_WORKTREE_ID]).toBe('editor')
    expect(s.activePendingCreationId).toBe('c-float-visible')
    expect(s.activeWorktreeId).toBe(WT_A)
    expect(s.activeFileId).toBeNull()
    expect(s.activeTabType).toBe('terminal')
    expectGroupPreserved(WT_A, GROUP_A, TERM_A)

    // 2. Menu action and recent-image click still work in floating panel when creation is in error state.
    useAppStore
      .getState()
      .updatePendingWorktreeCreation('c-float-visible', { status: 'error', error: 'git failed' })
    captureMenuPrimary(FILE_FLOAT_2, floatDeps)?.()
    await layoutApplyTestTransport.settle()
    await flushAsync()
    expect(activeFloatPath()).toBe(FILE_FLOAT_2)

    openFromFloating(FILE_FLOAT_IMG)
    await layoutApplyTestTransport.settle()
    await flushAsync()
    s = useAppStore.getState()
    expect(activeFloatPath()).toBe(FILE_FLOAT_IMG)
    expect(s.activePendingCreationId).toBe('c-float-visible')
    expect(s.activeFileId).toBeNull()

    // 3. In-flight floating panel open survives a new main-pane creation starting without touching main pane.
    layoutApplyTestTransport.answerWith('pending')
    openFromFloating(FILE_FLOAT_INFLIGHT)
    await flushAsync()
    startCreation('c-float-inflight')
    await settlePending()
    s = useAppStore.getState()
    expect(activeFloatPath()).toBe(FILE_FLOAT_INFLIGHT)
    expect(s.activePendingCreationId).toBe('c-float-inflight')
    expect(s.activeWorktreeId).toBe(WT_A)
    expect(s.activeFileId).toBeNull()

    // 4. Cross-workspace open from floating panel records visible generation: drops on later creation, succeeds otherwise.
    const crossHostFile: HostWorkspaceFile = {
      kind: 'host',
      worktreeId: WT_B,
      worktreePath: '/work/beta',
      absolutePath: FILE_B,
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      isDirectory: false
    }
    const crossHold = deferred<HostWorkspaceFile>()
    vi.mocked(resolveHostWorkspaceFile).mockReturnValueOnce(crossHold.promise)
    const openSentBeforeCross = layoutApplyTestTransport.sentOfType('openEditorTab').length
    openFromFloating(FILE_B)
    startCreation('c-float-later')
    crossHold.resolve(crossHostFile)
    await flushAsync()
    expect(layoutApplyTestTransport.sentOfType('openEditorTab')).toHaveLength(openSentBeforeCross)
    expect(useAppStore.getState().activePendingCreationId).toBe('c-float-later')
    expect(useAppStore.getState().activeWorktreeId).toBe(WT_A)

    // Without a later creation, cross-workspace open from uncovered floating panel proceeds to WT_B.
    vi.mocked(resolveHostWorkspaceFile).mockResolvedValueOnce(crossHostFile)
    openFromFloating(FILE_B)
    await layoutApplyTestTransport.settle()
    await flushAsync()
    expect(useAppStore.getState().activeWorktreeId).toBe(WT_B)
    expect(useAppStore.getState().activeFileId).toBe(FILE_B)
  })
})
