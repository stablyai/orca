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
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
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
  return { focus, insertTypedText, insertFileReferences, root }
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
  const leafId = '00000000-0000-4000-8000-000000000000'
  registerComposer('other-scope', 'other-workspace', 'other-terminal-tab')
  const target = registerComposer(makePaneKey('terminal-tab', leafId), 'workspace', 'terminal-tab')
  const manager = {
    getActivePane: () => ({ leafId })
  } as unknown as PaneManager
  releases.push(
    registerTerminalPaneInputTarget({
      tabId: 'terminal-tab',
      worktreeId: 'workspace',
      activePaneIsChatLeaf: true,
      managerRef: { current: manager },
      paneTransportsRef: { current: new Map() }
    })
  )
  expect(await insertFileExplorerPathsInActivePane([node], 'relative', 'workspace')).toEqual({
    status: 'inserted'
  })

  expect(target.focus).toHaveBeenCalledWith({ glow: true })
  expect(target.insertFileReferences).toHaveBeenCalledWith(['src/file.ts'])
  expect(target.insertTypedText).not.toHaveBeenCalled()
})

it('inserts into the composer for the active terminal leaf, not the most recently focused one', async () => {
  const inactiveLeafId = '00000000-0000-4000-8000-000000000001'
  const activeLeafId = '00000000-0000-4000-8000-000000000002'
  const inactive = registerComposer(
    makePaneKey('terminal-tab', inactiveLeafId),
    'workspace',
    'terminal-tab'
  )
  const active = registerComposer(
    makePaneKey('terminal-tab', activeLeafId),
    'workspace',
    'terminal-tab'
  )
  active.root.dispatchEvent(new Event('focusin'))
  inactive.root.dispatchEvent(new Event('focusin'))
  const manager = {
    getActivePane: () => ({ leafId: activeLeafId })
  } as unknown as PaneManager
  releases.push(
    registerTerminalPaneInputTarget({
      tabId: 'terminal-tab',
      worktreeId: 'workspace',
      activePaneIsChatLeaf: true,
      managerRef: { current: manager },
      paneTransportsRef: { current: new Map() }
    })
  )

  expect(await insertFileExplorerPathsInActivePane([node], 'relative', 'workspace')).toEqual({
    status: 'inserted'
  })

  expect(active.insertFileReferences).toHaveBeenCalledWith(['src/file.ts'])
  expect(inactive.insertFileReferences).not.toHaveBeenCalled()
})
