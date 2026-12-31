import { afterEach, describe, expect, it } from 'vitest'
import { createTestStore, seedStore } from '@/store/testing/app-store-test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { getSharedWorktreeAgentRowsSelector } from '@/components/sidebar/workspace-card/activity/worktree-agent-rows-projection'
import { applyWebSessionTabsSnapshot } from '@/runtime/web-session-tabs-sync/snapshots/snapshot-api'
import { setPureClientServerEnvironment } from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import {
  makeSnapshot,
  resetWebSessionTabsSyncTestState
} from '@/runtime/web-session-tabs-sync/testing/web-session-tabs-sync.test-fixture'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import { MAIN_WINDOW_KEY } from '#shared/window-ownership/window-claims'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import type { StructuredTab } from '@/runtime/native-chat/tab-inventory/structured-agent-session-tabs'
import type { AgentSessionStatusSummary } from '#shared/agent-session/agent-session-wire'
import { projectStatus } from '@/components/native-chat/session/status/structured-agent-session-status-projection'
import {
  botSessionStandIn,
  projectBotSessions
} from '@/components/bots/chats/bot-background-session-stand-in'

const NOW = 1_700_000_000_000
const ENV = 'env-1'
const LEAF = '11111111-1111-4111-8111-111111111111'

afterEach(() => {
  setPureClientServerEnvironment(ENV, null)
  resetWebSessionTabsSyncTestState()
})

describe('getAgentPaneExecutionHost', () => {
  // The wire's connectionId is the server's own: read here, it hides the row or names a local SSH host.
  it.each([undefined, null, 'server-ssh'])(
    'keeps a mirrored row on its server without a pty binding (wire connectionId %s)',
    (connectionId) => {
      setPureClientServerEnvironment(ENV, () => true)
      const store = createTestStore()
      const worktreeId = 'repo1::/shared/env-1'
      const hostId = `runtime:${ENV}` as const
      seedStore(store, {
        worktreesByRepo: {
          repo1: [makeWorktree({ id: worktreeId, repoId: 'repo1', path: '/shared/env-1', hostId })]
        }
      })
      const surface = {
        type: 'terminal' as const,
        id: `worker::${LEAF}`,
        title: 'worker',
        parentTabId: 'worker',
        leafId: LEAF,
        isActive: true,
        status: 'ready' as const,
        terminal: 'term-worker',
        agentStatus: {
          state: 'working' as const,
          prompt: 'working',
          agentType: 'claude' as const,
          paneKey: `web-terminal-worker:${LEAF}`,
          terminalHandle: 'term-worker',
          worktreeId,
          ...(connectionId === undefined ? {} : { connectionId }),
          updatedAt: NOW,
          stateStartedAt: NOW,
          stateHistory: []
        }
      }
      store.setState(
        applyWebSessionTabsSnapshot(
          store.getState(),
          makeSnapshot([surface], { worktree: worktreeId }),
          ENV,
          NOW
        )
      )
      const rows = getSharedWorktreeAgentRowsSelector(worktreeId, hostId)(store.getState())
      expect(rows.map((row) => row.paneKey)).toEqual([`web-terminal-worker:${LEAF}`])
    }
  )

  it('keeps a mirrored structured chat row on its server without a chat tab', () => {
    setPureClientServerEnvironment(ENV, () => true)
    const store = createTestStore()
    const worktreeId = 'repo1::/shared/env-1'
    const hostId = `runtime:${ENV}` as const
    seedStore(store, {
      worktreesByRepo: {
        repo1: [makeWorktree({ id: worktreeId, repoId: 'repo1', path: '/shared/env-1', hostId })]
      }
    })
    const sessionId = 'mirrored-worker'
    const tab: StructuredTab = {
      id: `structured-agent-session-${sessionId}`,
      entityId: sessionId,
      groupId: 'host-group',
      worktreeId,
      executionHostId: hostId,
      contentType: 'agent-session',
      agentSessionAgent: 'claude',
      label: 'worker',
      customLabel: null,
      color: null,
      sortOrder: 0,
      createdAt: NOW
    }
    const summary: AgentSessionStatusSummary = {
      sessionId,
      workspaceId: worktreeId,
      agent: 'claude',
      status: 'working',
      latestPrompt: 'fix the build',
      updatedAt: NOW,
      hostExecutionOwned: true
    }
    store.getState().transactAgentStatuses((transaction) => {
      projectStatus(transaction, tab, summary, 'live', null)
    })
    const paneKey = chatPaneKey(sessionId)
    expect(store.getState().unifiedTabsByWorktree).toEqual({})
    expect(store.getState().agentStatusByPaneKey.get(paneKey)?.mirroredFromHostId).toBe(hostId)
    const rows = getSharedWorktreeAgentRowsSelector(worktreeId, hostId)(store.getState())
    expect(rows.map((row) => row.paneKey)).toEqual([paneKey])
  })

  it('keeps a paired server bot worker row without a tab', () => {
    setPureClientServerEnvironment(ENV, () => true)
    const store = createTestStore()
    const hostId = `runtime:${ENV}` as const
    const bot = stampBotHost(
      hostId,
      makeTestBot({ id: 'bot-remote', folderWorkspaceId: 'bot-home', agent: 'claude' })
    )
    const sessionId = 'bot-worker'
    const summary: AgentSessionStatusSummary = {
      sessionId,
      workspaceId: `folder:${bot.folderWorkspaceId}`,
      agent: 'claude',
      status: 'working',
      latestPrompt: 'fix the build',
      updatedAt: NOW,
      hostExecutionOwned: true
    }
    const place = botSessionStandIn(
      [bot],
      [],
      {},
      { snapshot: { claims: [], ownerByWorkspace: {} }, windowKey: MAIN_WINDOW_KEY },
      hostId
    )
    const [tab] = projectBotSessions(new Map([[sessionId, summary]]), place, hostId)
    expect(tab.executionHostId).toBe(hostId)
    seedStore(store, {
      worktreesByRepo: {
        repo1: [
          makeWorktree({
            id: tab.worktreeId,
            repoId: 'repo1',
            path: '/shared/bot-home',
            hostId
          })
        ]
      }
    })
    store.getState().transactAgentStatuses((transaction) => {
      projectStatus(transaction, tab, summary, 'live', null)
    })
    const paneKey = chatPaneKey(sessionId)
    const rows = getSharedWorktreeAgentRowsSelector(tab.worktreeId, hostId)(store.getState())
    expect(rows.map((row) => row.paneKey)).toEqual([paneKey])
  })
})
