import { beforeEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeStructuredChatTab, makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { resolveAgentRowMenuTab } from './agent-row-menu-target'

const term = { paneKey: 'term-1:leaf-1', tab: { id: 'term-1' } }
const chatRow = { paneKey: chatPaneKey('s-1'), tab: { id: 'chat-1' } }
const chat = makeStructuredChatTab({ id: 'chat-1', worktreeId: 'wt', entityId: 's-1' })

function resolve(tabs: Tab[], agent: Parameters<typeof resolveAgentRowMenuTab>[2]) {
  useAppStore.setState({ unifiedTabsByWorktree: { wt: tabs } })
  return resolveAgentRowMenuTab(useAppStore.getState(), 'wt', agent)
}

beforeEach(() => useAppStore.setState(useAppStore.getInitialState(), true))

it('resolves the tab behind an agent row, offers the fork only for a local chat and the delete for any chat', () => {
  const terminal = makeUnifiedTab({
    id: 'u-1',
    entityId: 'term-1',
    worktreeId: 'wt',
    groupId: 'g',
    contentType: 'terminal'
  })
  expect(resolve([terminal], term)).toEqual({
    reference: { unifiedTabId: 'u-1', kind: 'terminal', terminalTabId: 'term-1' },
    localChat: null,
    chat: null
  })
  const local = resolve([{ ...chat, executionHostId: 'local' }], chatRow)
  expect(local?.reference).toEqual({ unifiedTabId: 'chat-1', kind: 'chat', orcaSessionId: 's-1' })
  expect(local?.localChat?.nativeChat).toEqual({ sessionId: 's-1', agent: 'codex' })
  expect(local?.chat).toEqual({ hostId: 'local', sessionId: 's-1' })
  const remoteHost = toRuntimeExecutionHostId('env-1')
  const remote = resolve([{ ...chat, executionHostId: remoteHost }], chatRow)
  expect(remote?.localChat).toBeNull()
  expect(remote?.chat).toEqual({ hostId: remoteHost, sessionId: 's-1' })
  expect(resolve([terminal], { ...term, rowSource: 'subagent' })).toBeNull()
  expect(resolve([], term)).toBeNull()
})
