import { setImmediate } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { createGlobalSettingsFixture } from '../../../../../../shared/settings/global-settings-test-fixture'
import type { FileLinkOpenPlacement } from '../../../../../../shared/file-links/file-link-open-placement'
import type { TabGroupLayoutNode } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  captureEditorOpenLinkIntent,
  resolveEditorLinkOpenPlacement
} from '@/store/slices/editor/tabs/editor-open-target-group'
import { selectBrowserLinkDestination } from '@/lib/browser/navigation/browser-link-destination'
import { captureLinkOpenIntent } from '@/lib/links/placement/link-open-intent'
import {
  makeStructuredChatTab,
  makeTabGroup,
  makeUnifiedTab
} from '@/store/slices/tabs/tab-group.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { openLinkedFile } from './terminal-file-link-editor-open'
import { buildFileLinkActions } from './terminal-file-link-actions'
import { nativeChatFileLinkActions } from '@/components/native-chat/links/actions/native-chat-link-target-actions'
import * as fileOpenRouting from './terminal-file-open-routing'

// Read tab writes directly from the renderer store; layout-owner builds route through main first.
vi.mock('../../../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: false
}))

const WT = 'wt-file-link-placement'
const WT_PATH = '/repo'
const FILE = {
  filePath: '/repo/src/app.ts',
  relativePath: 'src/app.ts',
  worktreeId: WT,
  runtimeEnvironmentId: null
}

function seedWorkspace(options: {
  placement?: FileLinkOpenPlacement
  sourceKind?: 'terminal' | 'chat'
  groups?: string[]
  layout?: TabGroupLayoutNode
  editorIn?: string[]
}): void {
  useAppStore.setState(useAppStore.getInitialState(), true)
  const sourceKind = options.sourceKind ?? 'terminal'
  const groups = options.groups ?? ['a']
  const layout: TabGroupLayoutNode = options.layout ?? { type: 'leaf', groupId: 'a' }
  const editorIn = options.editorIn ?? []
  const sourceTab =
    sourceKind === 'chat'
      ? makeStructuredChatTab({ id: 'src-tab', worktreeId: WT, entityId: 'chat-1', groupId: 'a' })
      : makeUnifiedTab({
          id: 'src-tab',
          worktreeId: WT,
          entityId: 'term-1',
          groupId: 'a',
          contentType: 'terminal'
        })
  const editors = editorIn.map((groupId) =>
    makeUnifiedTab({
      id: `ed-${groupId}`,
      worktreeId: WT,
      entityId: `/repo/other-${groupId}.ts`,
      groupId,
      contentType: 'editor'
    })
  )
  useAppStore.setState({
    settings: createGlobalSettingsFixture(
      options.placement ? { fileLinkOpenPlacement: options.placement } : {}
    ),
    repos: [
      {
        id: 'repo1',
        path: WT_PATH,
        displayName: 'repo',
        badgeColor: '#000',
        addedAt: 0
      }
    ],
    worktreesByRepo: {
      repo1: [
        makeWorktree({
          id: WT,
          repoId: 'repo1',
          hostId: 'local',
          path: WT_PATH,
          branch: 'main',
          isMainWorktree: true,
          displayName: 'repo'
        })
      ]
    },
    unifiedTabsByWorktree: { [WT]: [sourceTab, ...editors] },
    groupsByWorktree: {
      [WT]: groups.map((id) =>
        makeTabGroup({
          id,
          worktreeId: WT,
          tabOrder: id === 'a' ? ['src-tab'] : [`ed-${id}`],
          activeTabId: id === 'a' ? 'src-tab' : `ed-${id}`
        })
      )
    },
    layoutByWorktree: { [WT]: layout },
    activeGroupIdByWorktree: { [WT]: 'a' }
  })
}

const twoGroupLayout: TabGroupLayoutNode = {
  type: 'split',
  direction: 'horizontal',
  first: { type: 'leaf', groupId: 'a' },
  second: { type: 'leaf', groupId: 'b' }
}

beforeEach(() => {
  vi.restoreAllMocks()
  seedWorkspace({})
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('file link open placement routing', () => {
  it('opens a resolved directory only for an ordinary folder open', async () => {
    const openFilePath = vi.fn(async () => true)
    vi.stubGlobal('window', {
      api: {
        fs: { stat: async () => ({ size: 0, isDirectory: true, mtime: 0 }) },
        shell: { openFilePath }
      }
    })
    const deps = { worktreeId: WT, worktreePath: WT_PATH, sourceTabId: 'src-tab' }
    fileOpenRouting.openDetectedFilePath('/repo/src', null, null, deps)
    await setImmediate()
    expect(openFilePath).toHaveBeenCalledExactlyOnceWith('/repo/src', 'local')

    openFilePath.mockClear()
    fileOpenRouting.openDetectedFilePath('/repo/src', null, null, {
      ...deps,
      placement: 'split'
    })
    await setImmediate()
    expect(openFilePath).not.toHaveBeenCalled()
  })

  it('opens a second editor view beside a matching source-group tab', () => {
    seedWorkspace({ placement: 'split', sourceKind: 'chat' })
    const state = useAppStore.getState()
    const currentGroup = captureEditorOpenLinkIntent(state, WT, 'src-tab', {
      explicitSourceGroup: true
    })!
    const automatic = captureEditorOpenLinkIntent(state, WT, 'src-tab')!
    const side = captureEditorOpenLinkIntent(state, WT, 'src-tab', { placement: 'split' })!
    const openFile = (intent: typeof side): boolean =>
      openLinkedFile(FILE, intent, { line: null, column: null }, () => true, false)
    const fileGroups = (): string[] =>
      useAppStore
        .getState()
        .unifiedTabsByWorktree[WT].filter((tab) => tab.entityId === FILE.filePath)
        .map((tab) => tab.groupId)

    expect(openFile(currentGroup)).toBe(true)
    expect(openFile(automatic)).toBe(true)
    expect(fileGroups()).toEqual(['a'])
    expect(openFile(side)).toBe(true)
    const groups = useAppStore.getState().groupsByWorktree[WT]
    expect(groups).toHaveLength(2)
    expect(fileGroups()).toEqual(['a', groups[1].id])
    expect(openFile(side)).toBe(true)
    expect(fileGroups()).toEqual(['a', groups[1].id])
  })

  it('splits beside a matching source-group HTML page and reuses an adjacent match', () => {
    seedWorkspace({ placement: 'current-group' })
    const url = 'file:///repo/index.html'
    const destination = {
      worktreeId: WT,
      executionHostId: 'local' as const,
      browserRuntimeEnvironmentId: null,
      profileHostId: 'local' as const,
      sessionProfileId: null,
      sessionPartition: null,
      resource: { kind: 'local-file' as const, url }
    }
    const state = useAppStore.getState()
    const sourcePage = state.createBrowserTab(WT, url, {
      targetGroupId: 'a',
      activate: false,
      sessionProfileId: null
    })
    const automatic = captureLinkOpenIntent(state, WT, 'src-tab')
    const side = captureLinkOpenIntent(state, WT, 'src-tab', { placement: 'split' })
    const select = (intent: typeof side): ReturnType<typeof selectBrowserLinkDestination> =>
      selectBrowserLinkDestination(useAppStore.getState(), destination, intent)

    expect(select(automatic)).toMatchObject({
      status: 'ready',
      groupId: 'a',
      match: { browserWorkspaceId: sourcePage.id }
    })
    const split = { sourceGroupId: 'a', splitDirection: 'right', activate: false } as const
    expect(select(side)).toEqual({ status: 'ready', split, match: null })

    const adjacentPage = state.createBrowserTab(WT, url, {
      split,
      activate: false,
      sessionProfileId: null
    })
    expect(select(side)).toMatchObject({
      status: 'ready',
      groupId: useAppStore.getState().groupsByWorktree[WT][1].id,
      match: { browserWorkspaceId: adjacentPage.id }
    })
  })

  it('splits right with one group and uses an adjacent group with two groups under default split placement', () => {
    const state = useAppStore.getState()
    const intent = captureEditorOpenLinkIntent(state, WT, 'src-tab')!
    expect(resolveEditorLinkOpenPlacement(state, WT, intent, FILE.filePath, 'edit')).toEqual({
      kind: 'split',
      split: { sourceGroupId: 'a', splitDirection: 'right', activate: false }
    })

    expect(openLinkedFile(FILE, intent, { line: null, column: null }, () => true, false)).toBe(true)
    const openedTab = useAppStore
      .getState()
      .unifiedTabsByWorktree[WT].find((tab) => tab.entityId === FILE.filePath)
    expect(openedTab?.groupId).toBeDefined()
    expect(openedTab?.groupId).not.toBe('a')

    seedWorkspace({
      placement: 'split',
      groups: ['a', 'b'],
      layout: twoGroupLayout,
      editorIn: ['b']
    })
    const multiState = useAppStore.getState()
    const multiIntent = captureEditorOpenLinkIntent(multiState, WT, 'src-tab')!
    expect(
      resolveEditorLinkOpenPlacement(multiState, WT, multiIntent, FILE.filePath, 'edit')
    ).toEqual({ kind: 'group', groupId: 'b' })
  })

  it('opens in the source group without splitting under current-group placement in single and multi-group layouts', () => {
    seedWorkspace({ placement: 'current-group' })
    const state = useAppStore.getState()
    const intent = captureEditorOpenLinkIntent(state, WT, 'src-tab')!
    expect(resolveEditorLinkOpenPlacement(state, WT, intent, FILE.filePath, 'edit')).toEqual({
      kind: 'group',
      groupId: 'a'
    })

    expect(openLinkedFile(FILE, intent, { line: null, column: null }, () => true, false)).toBe(true)
    expect(useAppStore.getState().groupsByWorktree[WT].map((group) => group.id)).toEqual(['a'])
    const openedTab = useAppStore
      .getState()
      .unifiedTabsByWorktree[WT].find((tab) => tab.entityId === FILE.filePath)
    expect(openedTab?.groupId).toBe('a')

    seedWorkspace({
      placement: 'current-group',
      groups: ['a', 'b'],
      layout: twoGroupLayout,
      editorIn: ['b']
    })
    const multiState = useAppStore.getState()
    const multiIntent = captureEditorOpenLinkIntent(multiState, WT, 'src-tab')!
    expect(
      resolveEditorLinkOpenPlacement(multiState, WT, multiIntent, FILE.filePath, 'edit')
    ).toEqual({ kind: 'group', groupId: 'a' })
  })

  it('honors explicit per-click overrides over the global placement setting', () => {
    seedWorkspace({ placement: 'split' })
    const splitState = useAppStore.getState()
    const explicitCurrentGroup = captureEditorOpenLinkIntent(splitState, WT, 'src-tab', {
      explicitSourceGroup: true
    })!
    expect(
      resolveEditorLinkOpenPlacement(splitState, WT, explicitCurrentGroup, FILE.filePath, 'edit')
    ).toEqual({ kind: 'group', groupId: 'a' })

    seedWorkspace({ placement: 'current-group' })
    const currentGroupState = useAppStore.getState()
    const explicitSide = captureEditorOpenLinkIntent(currentGroupState, WT, 'src-tab', {
      placement: 'split'
    })!
    expect(
      resolveEditorLinkOpenPlacement(currentGroupState, WT, explicitSide, FILE.filePath, 'edit')
    ).toEqual({
      kind: 'split',
      split: { sourceGroupId: 'a', splitDirection: 'right', activate: false }
    })

    expect(
      openLinkedFile(FILE, explicitSide, { line: null, column: null }, () => true, false)
    ).toBe(true)
    const openedTab = useAppStore
      .getState()
      .unifiedTabsByWorktree[WT].find((tab) => tab.entityId === FILE.filePath)
    expect(openedTab?.groupId).toBeDefined()
    expect(openedTab?.groupId).not.toBe('a')
  })

  it('applies fileLinkOpenPlacement to local HTML file links without changing web URL placement', () => {
    seedWorkspace({ placement: 'current-group' })
    const state = useAppStore.getState()
    const intent = captureLinkOpenIntent(state, WT, 'src-tab')
    const baseDestination = {
      worktreeId: WT,
      executionHostId: 'local' as const,
      browserRuntimeEnvironmentId: null,
      profileHostId: 'local' as const,
      sessionProfileId: null,
      sessionPartition: null
    }

    expect(
      selectBrowserLinkDestination(
        state,
        { ...baseDestination, resource: { kind: 'local-file', url: 'file:///repo/index.html' } },
        intent
      )
    ).toEqual({ status: 'ready', groupId: 'a', match: null })

    const explicitSide = captureLinkOpenIntent(state, WT, 'src-tab', { placement: 'split' })
    expect(
      selectBrowserLinkDestination(
        state,
        { ...baseDestination, resource: { kind: 'local-file', url: 'file:///repo/index.html' } },
        explicitSide
      )
    ).toEqual({
      status: 'ready',
      split: { sourceGroupId: 'a', splitDirection: 'right', activate: false },
      match: null
    })

    expect(
      selectBrowserLinkDestination(
        state,
        { ...baseDestination, resource: { kind: 'website', url: 'https://example.com/' } },
        intent
      )
    ).toEqual({
      status: 'ready',
      split: { sourceGroupId: 'a', splitDirection: 'right', activate: false },
      match: null
    })
  })
})

describe('LinkActionPopover file link placement actions', () => {
  const identityTranslate = (_key: string, fallback?: string): string => fallback ?? _key

  it('offers Open in new tab for both terminal and chat file links when default placement is split', () => {
    const openSpy = vi.spyOn(fileOpenRouting, 'openDetectedFilePath').mockImplementation(() => {})

    seedWorkspace({ placement: 'split', sourceKind: 'terminal' })
    const terminalActions = buildFileLinkActions(
      FILE.filePath,
      12,
      3,
      { worktreeId: WT, worktreePath: WT_PATH, sourceTabId: 'src-tab' },
      { kind: 'local' },
      identityTranslate
    )
    const terminalNewTab = terminalActions.secondaryActions?.find(
      (action) => action.label === 'Open in new tab'
    )
    expect(terminalNewTab).toBeDefined()
    expect(
      terminalActions.secondaryActions?.find((action) => action.label === 'Open to the side')
    ).toBeUndefined()
    terminalNewTab?.run()
    expect(openSpy).toHaveBeenLastCalledWith(
      FILE.filePath,
      12,
      3,
      expect.objectContaining({ openInSourceGroupSurface: 'internal' })
    )

    seedWorkspace({ placement: 'split', sourceKind: 'chat' })
    const chatActions = nativeChatFileLinkActions(
      { absolutePath: FILE.filePath, line: 8, column: null },
      { worktreeId: WT, worktreePath: WT_PATH, runtimeEnvironmentId: null, sourceTabId: 'src-tab' },
      identityTranslate
    )
    const chatNewTab = chatActions.secondaryActions?.find(
      (action) => action.label === 'Open in new tab'
    )
    expect(chatNewTab).toBeDefined()
    chatNewTab?.run()
    expect(openSpy).toHaveBeenLastCalledWith(
      FILE.filePath,
      8,
      null,
      expect.objectContaining({ openInSourceGroupSurface: 'internal' })
    )
  })

  it('offers Open to the side for both terminal and chat file links when default placement is current-group', () => {
    const openSpy = vi.spyOn(fileOpenRouting, 'openDetectedFilePath').mockImplementation(() => {})

    seedWorkspace({ placement: 'current-group', sourceKind: 'terminal' })
    const terminalActions = buildFileLinkActions(
      FILE.filePath,
      12,
      3,
      { worktreeId: WT, worktreePath: WT_PATH, sourceTabId: 'src-tab' },
      { kind: 'local' },
      identityTranslate
    )
    const terminalToSide = terminalActions.secondaryActions?.find(
      (action) => action.label === 'Open to the side'
    )
    expect(terminalToSide).toBeDefined()
    expect(
      terminalActions.secondaryActions?.find((action) => action.label === 'Open in new tab')
    ).toBeUndefined()
    terminalToSide?.run()
    expect(openSpy).toHaveBeenLastCalledWith(
      FILE.filePath,
      12,
      3,
      expect.objectContaining({ placement: 'split' })
    )

    seedWorkspace({ placement: 'current-group', sourceKind: 'chat' })
    const chatActions = nativeChatFileLinkActions(
      { absolutePath: FILE.filePath, line: null, column: null },
      { worktreeId: WT, worktreePath: WT_PATH, runtimeEnvironmentId: null, sourceTabId: 'src-tab' },
      identityTranslate
    )
    const chatToSide = chatActions.secondaryActions?.find(
      (action) => action.label === 'Open to the side'
    )
    expect(chatToSide).toBeDefined()
    expect(
      chatActions.secondaryActions?.find((action) => action.label === 'Open in new tab')
    ).toBeUndefined()
    chatToSide?.run()
    expect(openSpy).toHaveBeenLastCalledWith(
      FILE.filePath,
      null,
      null,
      expect.objectContaining({ placement: 'split' })
    )
  })

  it('omits alternate placement actions for folders and worktree root links', () => {
    seedWorkspace({ placement: 'current-group', sourceKind: 'chat' })
    const folderActions = nativeChatFileLinkActions(
      { absolutePath: '/repo/src', line: null, column: null, isDirectoryHint: true },
      { worktreeId: WT, worktreePath: WT_PATH, runtimeEnvironmentId: null, sourceTabId: 'src-tab' },
      identityTranslate
    )
    expect(
      folderActions.secondaryActions?.filter(
        (action) => action.label === 'Open in new tab' || action.label === 'Open to the side'
      ) ?? []
    ).toEqual([])

    const worktreeRootActions = buildFileLinkActions(
      WT_PATH,
      null,
      null,
      { worktreeId: WT, worktreePath: WT_PATH, sourceTabId: 'src-tab' },
      { kind: 'local' },
      identityTranslate
    )
    expect(
      worktreeRootActions.secondaryActions?.filter(
        (action) => action.label === 'Open in new tab' || action.label === 'Open to the side'
      ) ?? []
    ).toEqual([])
  })
})
