import { afterEach, describe, expect, it } from 'vitest'
import { createTestStore, seedStore } from '../../../testing/app-store-test-fixture'
import { makeWorktree } from '../../worktrees/worktree.test-fixture'
import { getSharedWorktreeAgentRowsSelector } from '@/components/sidebar/workspace-card/activity/worktree-agent-rows-projection'
import { applyWebSessionTabsSnapshot } from '@/runtime/web-session-tabs-sync/snapshots/snapshot-api'
import { setPureClientServerEnvironment } from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import {
  makeSnapshot,
  resetWebSessionTabsSyncTestState
} from '@/runtime/web-session-tabs-sync/testing/web-session-tabs-sync.test-fixture'
import { getAgentPaneExecutionHost } from './agent-pane-execution-host'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'

const NOW = 1_700_000_000_000
const ENV = 'env-1'
const REMOTE: ExecutionHostId = `runtime:${ENV}`
const LEAF = '11111111-1111-4111-8111-111111111111'

const mirroredStatus = (): AgentStatusEntry => ({
  state: 'working',
  prompt: 'working',
  agentType: 'claude',
  paneKey: `web-terminal-worker:${LEAF}`,
  terminalHandle: 'term-worker',
  worktreeId: `repo1::/shared/${ENV}`,
  updatedAt: NOW,
  stateStartedAt: NOW,
  stateHistory: []
})

afterEach(() => {
  setPureClientServerEnvironment(ENV, null)
  resetWebSessionTabsSyncTestState()
})

describe('getAgentPaneExecutionHost', () => {
  it('reads a mirrored row host from its server when no remote pty binding exists', () => {
    const store = createTestStore()
    seedStore(store, {})
    const entry = { ...mirroredStatus(), connectionId: ENV, mirroredFromHostId: REMOTE }
    expect(getAgentPaneExecutionHost(store.getState(), entry.paneKey, entry, null)).toBe(REMOTE)
    expect(
      getAgentPaneExecutionHost(store.getState(), entry.paneKey, { ...entry, connectionId: null })
    ).toBe(REMOTE)
  })

  it('keeps a mirrored agent row in the host-scoped rows a paired desktop sidebar draws', () => {
    setPureClientServerEnvironment(ENV, () => true)
    const store = createTestStore()
    const worktreeId = `repo1::/shared/${ENV}`
    seedStore(store, {
      worktreesByRepo: {
        repo1: [
          makeWorktree({ id: worktreeId, repoId: 'repo1', path: '/shared/env-1', hostId: REMOTE })
        ]
      }
    })
    const status = { ...mirroredStatus(), worktreeId }
    const surface = {
      type: 'terminal' as const,
      id: `worker::${LEAF}`,
      title: 'worker',
      parentTabId: 'worker',
      leafId: LEAF,
      isActive: true,
      status: 'ready' as const,
      terminal: 'term-worker',
      agentStatus: status
    }
    store.setState(
      applyWebSessionTabsSnapshot(
        store.getState(),
        makeSnapshot([surface], { worktree: worktreeId }),
        ENV,
        NOW
      )
    )
    const rows = getSharedWorktreeAgentRowsSelector(worktreeId, REMOTE)(store.getState())
    expect(rows.map((row) => row.paneKey)).toEqual([`web-terminal-worker:${LEAF}`])
  })
})
