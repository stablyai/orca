import { beforeEach, expect, it, vi } from 'vitest'

const openReplies = vi.hoisted((): ((reply: unknown) => void)[] => [])
const sent = vi.hoisted((): { type: string; groupId?: string; tabId?: string }[] => [])

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (
    _target: unknown,
    _method: string,
    params: { command: { type: string; groupId?: string; tabId?: string } }
  ) => {
    sent.push(params.command)
    return params.command.type === 'openEditorTab'
      ? new Promise((resolve) => openReplies.push(resolve))
      : Promise.resolve({ ok: true, result: {} })
  }
}))

vi.mock('@/store/index', async () => {
  const { createTestStore } = await import('@/store/testing/app-store-test-fixture')
  return { useAppStore: createTestStore() }
})

const { useAppStore: store } = await import('@/store/index')
const { openMarkdownPreviewToSide } = await import('./markdown-preview-to-side')

const WT = 'repo-1::/work/feature'
const groupIds = () => store.getState().groupsByWorktree[WT].map((group) => group.id)
const flush = () => new Promise<void>((resolve) => setImmediate(resolve))
const diffTab = {
  id: 'diff-tab',
  entityId: 'combined-diff-1',
  groupId: 'diff-group',
  worktreeId: WT,
  contentType: 'editor' as const,
  label: 'Diff',
  customLabel: null,
  color: null,
  sortOrder: 0,
  createdAt: 1
}

function seed(sideGroup?: 'side-group'): void {
  // An empty side group, as a split landing pane leaves it; it owns no tab for closeEmptyGroup to keep.
  const groups = sideGroup
    ? [
        { id: 'diff-group', worktreeId: WT, activeTabId: 'diff-tab', tabOrder: ['diff-tab'] },
        { id: sideGroup, worktreeId: WT, activeTabId: null, tabOrder: [] }
      ]
    : [{ id: 'diff-group', worktreeId: WT, activeTabId: 'diff-tab', tabOrder: ['diff-tab'] }]
  store.setState({
    activeWorktreeId: WT,
    openFiles: [],
    groupsByWorktree: { [WT]: groups },
    layoutByWorktree: {
      [WT]: sideGroup
        ? {
            type: 'split',
            direction: 'horizontal',
            first: { type: 'leaf', groupId: 'diff-group' },
            second: { type: 'leaf', groupId: sideGroup },
            ratio: 0.5
          }
        : { type: 'leaf', groupId: 'diff-group' }
    },
    activeGroupIdByWorktree: { [WT]: 'diff-group' },
    unifiedTabsByWorktree: { [WT]: [diffTab] }
  })
}

function openSidePreview(): void {
  openMarkdownPreviewToSide({
    filePath: '/work/feature/README.md',
    relativePath: 'README.md',
    worktreeId: WT,
    placementWorkspaceId: WT,
    sourceGroupId: 'diff-group'
  })
}

beforeEach(() => {
  openReplies.length = 0
  sent.length = 0
  seed()
})

it('closes the side split when another window answers with its preview tab', async () => {
  openSidePreview()
  await flush()
  expect(groupIds()).toHaveLength(2)
  expect(openReplies).toHaveLength(1)

  openReplies[0]({ ok: true, result: { tabId: 'other-window-preview-tab' } })
  await flush()

  expect(groupIds()).toEqual(['diff-group'])
  expect(store.getState().layoutByWorktree[WT]).toEqual({ type: 'leaf', groupId: 'diff-group' })
  expect(store.getState().activeGroupIdByWorktree[WT]).toBe('diff-group')
})

it('keeps an empty existing side group and opens into it', async () => {
  seed('side-group')
  openSidePreview()
  await flush()
  expect(groupIds()).toEqual(['diff-group', 'side-group'])
  expect(sent.map((command) => command.type)).toEqual(['openEditorTab'])
  expect(sent[0].groupId).toBe('side-group')

  openReplies[0]({ ok: true, result: { tabId: 'other-window-preview-tab' } })
  await flush()

  expect(groupIds()).toEqual(['diff-group', 'side-group'])
  expect(sent.map((command) => command.type)).toEqual(['openEditorTab'])
})
