import type * as RuntimeRpcCallModule from '@/runtime/rpc/calls/runtime-rpc-call'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { captureEditorOpenLinkIntent } from '@/store/slices/editor/tabs/editor-open-target-group'
import {
  makeStructuredChatTab,
  makeTabGroup,
  makeUnifiedTab
} from '@/store/slices/tabs/tab-group.test-fixture'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '@/store/slices/tabs/tabs-drawn-from-main.test-fixture'
import type { TabGroupLayoutNode } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { openLinkedFile } from './terminal-file-link-editor-open'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeRpcClientWithLayoutApply({
    ...(await importOriginal<typeof RuntimeRpcCallModule>()),
    callRuntimeRpc: vi.fn().mockResolvedValue({ ok: true })
  })
)
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await importOriginal())
)

// A chat's explicit "Open Markdown Preview" through the router's own open call: it must land beside the
// chat like an editor open of the same link, never over it.
const WT = 'wt-md-preview'
const FILE = {
  filePath: '/repo/docs/notes.md',
  relativePath: 'docs/notes.md',
  worktreeId: WT,
  runtimeEnvironmentId: null
}
const state = () => useAppStore.getState()
const previewTabs = () =>
  (state().unifiedTabsByWorktree[WT] ?? []).filter((tab) =>
    tab.entityId.startsWith('markdown-preview::')
  )

let main: TabsDrawnFromMain | undefined

async function seed(
  groups: string[],
  layout: TabGroupLayoutNode,
  editorIn: string[] = []
): Promise<void> {
  main?.close()
  useAppStore.setState(useAppStore.getInitialState(), true)
  const chat = makeStructuredChatTab({ id: 'chat', worktreeId: WT, entityId: 'chat', groupId: 'a' })
  const editors = editorIn.map((groupId) =>
    makeUnifiedTab({ id: `ed-${groupId}`, worktreeId: WT, groupId, contentType: 'editor' })
  )
  useAppStore.setState({
    unifiedTabsByWorktree: { [WT]: [chat, ...editors] },
    groupsByWorktree: {
      [WT]: groups.map((id) =>
        makeTabGroup({
          id,
          worktreeId: WT,
          tabOrder: id === 'a' ? ['chat'] : [`ed-${id}`],
          activeTabId: id === 'a' ? 'chat' : `ed-${id}`
        })
      )
    },
    layoutByWorktree: { [WT]: layout },
    activeGroupIdByWorktree: { [WT]: 'a' }
  })
  main = await drawTabsFromMain(useAppStore)
}

const open = (isCurrent = () => true) =>
  openLinkedFile(
    FILE,
    captureEditorOpenLinkIntent(state(), WT, 'chat'),
    { line: null, column: null },
    isCurrent,
    true
  )

beforeEach(async () => {
  await seed(['a'], { type: 'leaf', groupId: 'a' })
})

afterEach(() => {
  main?.close()
  main = undefined
})

it('with one group, opens in a new split beside the chat and leaves the chat showing', async () => {
  expect(open()).toBe(true)
  await main!.settle()
  const [preview] = previewTabs()
  expect(preview?.groupId).toBeDefined()
  expect(preview?.groupId).not.toBe('a')
  expect(state().groupsByWorktree[WT].find((group) => group.id === 'a')?.activeTabId).toBe('chat')
})

it('opens in the editor group next to the chat, and a second open reuses that preview', async () => {
  await seed(
    ['a', 'b'],
    {
      type: 'split',
      direction: 'horizontal',
      first: { type: 'leaf', groupId: 'a' },
      second: { type: 'leaf', groupId: 'b' }
    },
    ['b']
  )
  expect(open()).toBe(true)
  await main!.settle()
  expect(previewTabs().map((tab) => tab.groupId)).toEqual(['b'])
  expect(open()).toBe(true)
  await main!.settle()
  expect(previewTabs().map((tab) => tab.groupId)).toEqual(['b'])
  expect(state().groupsByWorktree[WT].map((group) => group.id)).toEqual(['a', 'b'])
})

it('lands beside the chat even when focus moves to another group mid-open', async () => {
  await seed(
    ['a', 'b', 'c'],
    {
      type: 'split',
      direction: 'horizontal',
      first: { type: 'leaf', groupId: 'a' },
      second: {
        type: 'split',
        direction: 'vertical',
        first: { type: 'leaf', groupId: 'b' },
        second: { type: 'leaf', groupId: 'c' }
      }
    },
    ['b', 'c']
  )
  const intent = captureEditorOpenLinkIntent(state(), WT, 'chat')
  state().focusGroup(WT, 'c')
  expect(openLinkedFile(FILE, intent, { line: null, column: null }, () => true, true)).toBe(true)
  await main!.settle()
  expect(previewTabs().map((tab) => tab.groupId)).toEqual(['b'])
})

it('a superseded click opens nothing', async () => {
  expect(open(() => false)).toBe(false)
  await main!.settle()
  expect(previewTabs()).toEqual([])
  expect(state().openFiles).toEqual([])
})
