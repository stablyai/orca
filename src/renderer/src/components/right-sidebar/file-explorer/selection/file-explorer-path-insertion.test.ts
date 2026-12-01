// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { registerNativeChatComposerDestination } from '@/components/native-chat/composer/focus/native-chat-composer-destination'
import type { NativeChatComposerHandle } from '@/components/native-chat/composer/native-chat-composer-types'
import { clearNativeChatComposerDraftsForTests } from '@/components/native-chat/drafts/native-chat-draft-reset'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '@/components/native-chat/drafts/native-chat-composer-draft-storage'
import { insertFileExplorerPathsInActivePane } from './file-explorer-path-insertion'
import { registerTerminalPaneInputTarget } from '@/components/terminal-pane/input/terminal-pane-input-target-registry'
import type { TreeNode } from '../tree/file-explorer-types'
import { useAppStore } from '@/store/index'

const releases: (() => void)[] = []

function registerComposer(scopeKey: string, workspaceId: string, tabId: string) {
  const root = document.createElement('div')
  document.body.append(root)
  const focus = vi.fn(() => true)
  const insertTypedText = vi.fn(() => true)
  const insertFileReferences = vi.fn(() => true)
  const handle: NativeChatComposerHandle = {
    insertAgentReferences: () => false,
    focus,
    insertTypedText,
    insertFileReferences,
    acceptsText: () => true,
    appendText: () => {},
    handlePasteEvent: () => {},
    pasteFromClipboard: () => {},
    contains: () => false
  }
  releases.push(
    registerNativeChatComposerDestination(
      root,
      { current: handle },
      true,
      scopeKey,
      workspaceId,
      tabId
    )
  )
  return { focus, insertTypedText, insertFileReferences }
}

const node: TreeNode = {
  name: 'file.ts',
  path: '/repo/src/file.ts',
  relativePath: 'src/file.ts',
  isDirectory: false,
  depth: 2
}

let previousStoreState: Pick<
  ReturnType<typeof useAppStore.getState>,
  'activeGroupIdByWorktree' | 'groupsByWorktree' | 'unifiedTabsByWorktree'
>

beforeEach(() => {
  setNativeChatComposerDraftStorageForTests(createMemoryNativeChatComposerDraftStorage())
  const state = useAppStore.getState()
  previousStoreState = {
    activeGroupIdByWorktree: state.activeGroupIdByWorktree,
    groupsByWorktree: state.groupsByWorktree,
    unifiedTabsByWorktree: state.unifiedTabsByWorktree
  }
  useAppStore.setState({
    activeGroupIdByWorktree: { ...state.activeGroupIdByWorktree, workspace: 'group' },
    groupsByWorktree: {
      ...state.groupsByWorktree,
      workspace: [
        {
          id: 'group',
          worktreeId: 'workspace',
          activeTabId: 'chat-tab',
          tabOrder: ['chat-tab']
        }
      ]
    },
    unifiedTabsByWorktree: {
      ...state.unifiedTabsByWorktree,
      workspace: [
        {
          id: 'chat-tab',
          entityId: 'terminal-tab',
          groupId: 'group',
          worktreeId: 'workspace',
          contentType: 'terminal',
          label: 'Chat',
          customLabel: null,
          color: null,
          sortOrder: 0,
          createdAt: 1,
          viewMode: 'chat'
        }
      ]
    }
  })
})

afterEach(() => {
  for (const release of releases.splice(0)) {
    release()
  }
  useAppStore.setState(previousStoreState)
  clearNativeChatComposerDraftsForTests()
  document.body.replaceChildren()
})

it('inserts relative file references into the active chat composer', async () => {
  registerComposer('other-scope', 'other-workspace', 'other-terminal-tab')
  const target = registerComposer('workspace-scope', 'workspace', 'terminal-tab')
  releases.push(
    registerTerminalPaneInputTarget({
      tabId: 'terminal-tab',
      worktreeId: 'workspace',
      activePaneIsChatLeaf: true,
      managerRef: { current: null },
      paneTransportsRef: { current: new Map() }
    })
  )
  expect(await insertFileExplorerPathsInActivePane([node], 'relative', 'workspace')).toBe(true)

  expect(target.focus).toHaveBeenCalledWith({ glow: true })
  expect(target.insertFileReferences).toHaveBeenCalledWith(['src/file.ts'])
  expect(target.insertTypedText).not.toHaveBeenCalled()
})
