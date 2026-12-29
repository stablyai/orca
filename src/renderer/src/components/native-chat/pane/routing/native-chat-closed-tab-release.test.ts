// @vitest-environment happy-dom
import { cleanup } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { chatPaneAddressTabId } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { retireNativeChatSubagentViews } from '@/lib/agent-session/navigation/native-chat-open-subagent'
import {
  readNativeChatViewMemory,
  releaseNativeChatViewTabs,
  writeNativeChatViewMemory
} from '../ownership/native-chat-view-memory'
import { forgetChatLayer, reportChatLayerTabs } from './native-chat-closed-tab-release'

const TAB = { tabId: 'tab-1', worktreeId: 'wt-1' }
const SESSION = 'session-cross-workspace'

afterEach(() => {
  cleanup()
  retireNativeChatSubagentViews(chatPaneAddressTabId(SESSION))
  releaseNativeChatViewTabs([TAB.tabId, 'tab-r', 'tab-m', 'tab-c'])
})

it('a renamed workspace or a tab moved to another keeps its open chats, and releases them once closed', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these checks read only a tab's id.
  const tab = (id: string): Tab => ({ id }) as Tab
  const renamed = { tabId: 'tab-r', worktreeId: 'wt-old' }
  const moved = { tabId: 'tab-m', worktreeId: 'wt-m' }
  useAppStore.setState({
    unifiedTabsByWorktree: { 'wt-old': [tab('tab-r')], 'wt-m': [tab('tab-m')] }
  })
  reportChatLayerTabs('layer-old', 'wt-old', new Set(['tab-r']))
  reportChatLayerTabs('layer-m', 'wt-m', new Set(['tab-m']))
  writeNativeChatViewMemory(renamed, 'kept', 1)
  writeNativeChatViewMemory(moved, 'kept', 1)
  // The rename moves the tab to the new id; a drag moves tab-m out of its workspace.
  useAppStore.setState({
    unifiedTabsByWorktree: { 'wt-new': [tab('tab-r'), tab('tab-m')], 'wt-m': [] }
  })
  reportChatLayerTabs('layer-m', 'wt-m', new Set())
  forgetChatLayer('layer-old', 'wt-old')
  forgetChatLayer('layer-m', 'wt-m')
  expect(readNativeChatViewMemory(renamed, 'kept')).toBe(1)
  expect(readNativeChatViewMemory(moved, 'kept')).toBe(1)
  // Both close later in their new workspace, with no layer showing it: still released.
  useAppStore.setState({ unifiedTabsByWorktree: { 'wt-new': [], 'wt-1': [] } })
  reportChatLayerTabs('layer-1', 'wt-1', new Set())
  forgetChatLayer('layer-1', 'wt-1')
  expect(readNativeChatViewMemory(renamed, 'kept')).toBeUndefined()
  expect(readNativeChatViewMemory(moved, 'kept')).toBeUndefined()
})
