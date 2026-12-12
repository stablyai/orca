import { beforeEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeStructuredChatTab, makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { resolveAgentRowMenuTab } from './agent-row-menu-target'

const terminal = makeUnifiedTab({
  id: 'unified-1',
  entityId: 'term-1',
  worktreeId: 'wt',
  groupId: 'g',
  contentType: 'terminal'
})

function resolve(tabs: Tab[], agent: Parameters<typeof resolveAgentRowMenuTab>[2]) {
  useAppStore.setState({ unifiedTabsByWorktree: { wt: tabs } })
  return resolveAgentRowMenuTab(useAppStore.getState(), 'wt', agent)
}

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
})

describe('resolveAgentRowMenuTab', () => {
  it('copies the terminal tab behind a terminal agent and offers no chat fork', () => {
    expect(resolve([terminal], { paneKey: 'term-1:leaf-1', tab: { id: 'term-1' } })).toEqual({
      reference: { unifiedTabId: 'unified-1', kind: 'terminal', terminalTabId: 'term-1' },
      localChat: null
    })
  })

  it('offers continue-in-terminal only for a chat this computer runs', () => {
    const local = makeStructuredChatTab({
      id: 'chat-1',
      worktreeId: 'wt',
      entityId: 'session-1',
      executionHostId: 'local'
    })
    const row = { paneKey: chatPaneKey('session-1'), tab: { id: 'chat-1' } }
    expect(resolve([local], row)).toEqual({
      reference: { unifiedTabId: 'chat-1', kind: 'chat', orcaSessionId: 'session-1' },
      localChat: {
        tab: { id: 'chat-1', worktreeId: 'wt' },
        nativeChat: { sessionId: 'session-1', agent: 'codex' }
      }
    })
    const remote = { ...local, executionHostId: toRuntimeExecutionHostId('env-1') }
    expect(resolve([remote], row)?.localChat).toBeNull()
  })

  it('has no tab for a sub-agent row or a closed tab', () => {
    const subagent = {
      paneKey: 'term-1:leaf-1',
      tab: { id: 'term-1' },
      rowSource: 'subagent' as const
    }
    expect(resolve([terminal], subagent)).toBeNull()
    expect(resolve([], { paneKey: 'term-1:leaf-1', tab: { id: 'term-1' } })).toBeNull()
  })
})
