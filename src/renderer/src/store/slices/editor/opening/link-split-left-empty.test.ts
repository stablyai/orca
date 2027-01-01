import { beforeEach, expect, it, vi } from 'vitest'

const openReplies = vi.hoisted((): ((reply: unknown) => void)[] => [])

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (_target: unknown, _method: string, params: { command: { type: string } }) =>
    params.command.type === 'openEditorTab'
      ? new Promise((resolve) => openReplies.push(resolve))
      : Promise.resolve({ ok: true, result: {} })
}))

vi.mock('@/store/index', async () => {
  const { createTestStore } = await import('@/store/testing/app-store-test-fixture')
  return { useAppStore: createTestStore() }
})

const { useAppStore: store } = await import('@/store/index')
const { openMarkdownPreviewToSide } =
  await import('@/components/editor/combined-diff/review-controls/markdown-preview-to-side')

const WT = 'repo-1::/work/feature'
const intent = { workspaceId: WT, sourceTabId: 'chat', hostId: null }
const fileAt = (name: string) => ({
  filePath: `/work/feature/${name}`,
  relativePath: name,
  worktreeId: WT,
  language: 'markdown'
})
const groupIds = () => store.getState().groupsByWorktree[WT].map((group) => group.id)
const flush = () => new Promise<void>((resolve) => setImmediate(resolve))

/** Main's answer when another window already shows the file. */
async function answerFromAnotherWindow(index: number): Promise<void> {
  openReplies[index]({ ok: true, result: { tabId: `other-window-tab-${index}` } })
  await flush()
}

beforeEach(() => {
  openReplies.length = 0
  store.setState({
    activeWorktreeId: WT,
    openFiles: [],
    groupsByWorktree: {
      [WT]: [{ id: 'chat-group', worktreeId: WT, activeTabId: 'chat', tabOrder: ['chat'] }]
    },
    layoutByWorktree: { [WT]: { type: 'leaf', groupId: 'chat-group' } },
    activeGroupIdByWorktree: { [WT]: 'chat-group' },
    unifiedTabsByWorktree: {
      [WT]: [
        {
          id: 'chat',
          entityId: 'session-1',
          groupId: 'chat-group',
          worktreeId: WT,
          contentType: 'agent-session',
          label: 'Chat',
          customLabel: null,
          color: null,
          sortOrder: 0,
          createdAt: 1
        }
      ]
    }
  })
})

it.each([
  [
    'an editor link',
    () =>
      store.getState().openFileForLink({ ...fileAt('a.md'), mode: 'edit' }, {}, intent, undefined)
  ],
  [
    'a Markdown preview link',
    () => store.getState().openMarkdownPreview(fileAt('a.md'), { linkIntent: intent })
  ],
  [
    'a Markdown preview to the side',
    () => openMarkdownPreviewToSide({ ...fileAt('a.md'), sourceGroupId: 'chat-group' })
  ]
])('closes the split of %s that another window answers', async (_name, open) => {
  await open()
  expect(groupIds()).toHaveLength(2)

  await answerFromAnotherWindow(0)

  expect(groupIds()).toEqual(['chat-group'])
  expect(store.getState().layoutByWorktree[WT]).toEqual({ type: 'leaf', groupId: 'chat-group' })
  expect(store.getState().activeGroupIdByWorktree[WT]).toBe('chat-group')
})

it('keeps the split while a second link may still fill it', async () => {
  const open = (name: string) =>
    store.getState().openFileForLink({ ...fileAt(name), mode: 'edit' }, {}, intent, undefined)
  await open('a.md')
  await open('b.md')
  expect(groupIds()).toHaveLength(2)

  await answerFromAnotherWindow(0)
  expect(groupIds()).toHaveLength(2)

  await answerFromAnotherWindow(1)
  expect(groupIds()).toEqual(['chat-group'])
})
