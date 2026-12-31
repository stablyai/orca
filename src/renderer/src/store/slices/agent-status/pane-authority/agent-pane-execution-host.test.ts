import { afterEach, describe, expect, it } from 'vitest'
import {
  chatPaneKey,
  structuredAgentSessionTabId
} from '#shared/agent-session/view/structured-agent-session-projection'
import { createTestStore, seedStore } from '@/store/testing/app-store-test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { getSharedWorktreeAgentRowsSelector } from '@/components/sidebar/workspace-card/activity/worktree-agent-rows-projection'
import { applyWebSessionTabsSnapshot } from '@/runtime/web-session-tabs-sync/snapshots/snapshot-api'
import { setPureClientServerEnvironment } from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import {
  makeSnapshot,
  resetWebSessionTabsSyncTestState
} from '@/runtime/web-session-tabs-sync/testing/web-session-tabs-sync.test-fixture'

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

  it('keeps a tabless structured chat row on its paired server workspace card', () => {
    const store = createTestStore()
    const worktreeId = 'repo1::/shared/env-1'
    const hostId = `runtime:${ENV}` as const
    const sessionId = 'bot-worker-1'
    const paneKey = chatPaneKey(sessionId)
    seedStore(store, {
      worktreesByRepo: {
        repo1: [makeWorktree({ id: worktreeId, repoId: 'repo1', path: '/shared/env-1', hostId })]
      }
    })
    store
      .getState()
      .setAgentStatus(
        paneKey,
        { state: 'working', prompt: 'working', agentType: 'codex' },
        'Worker',
        { updatedAt: NOW, stateStartedAt: NOW },
        { tabId: structuredAgentSessionTabId(sessionId), worktreeId }
      )
    const rows = getSharedWorktreeAgentRowsSelector(worktreeId, hostId)(store.getState())
    expect(rows.map((row) => row.paneKey)).toEqual([paneKey])
  })
})
