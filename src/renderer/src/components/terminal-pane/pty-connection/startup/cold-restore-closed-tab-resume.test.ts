import { describe, expect, it, vi } from 'vitest'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { SleepingAgentSessionRecord } from '../../../../../../shared/agent-session/lifecycle/agent-session-resume'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'

vi.mock('@/store/index', async () => {
  const { createTestStore } = await import('@/store/testing/app-store-test-fixture')
  return { useAppStore: createTestStore() }
})

import { useAppStore } from '@/store/index'
import { findColdRestoreResumeSource } from './cold-restore-resume-startup'

const WORKSPACE = 'folder:cold-restore-closed-tab'
const TAB_ID = '5c1e4d7a-8b3f-4a29-9e60-1d7c5b8a3f42'
const PANE_KEY = `${TAB_ID}:2b9e4c27-8a3d-4f60-b5e2-9c7d0a6f3e18`
const NOW = Date.now()

function workingStatus(): AgentStatusEntry {
  return {
    connectionId: 'local',
    state: 'working',
    prompt: 'keep going',
    agentType: 'claude',
    paneKey: PANE_KEY,
    worktreeId: WORKSPACE,
    providerSession: { key: 'session_id', id: 'cold-restore-conversation' },
    updatedAt: NOW,
    stateStartedAt: NOW,
    stateHistory: []
  }
}

function workingRecord(now: number): SleepingAgentSessionRecord {
  return {
    paneKey: PANE_KEY,
    worktreeId: WORKSPACE,
    agent: 'claude',
    providerSession: { key: 'session_id', id: 'cold-restore-conversation' },
    prompt: 'keep going',
    state: 'working',
    origin: 'live',
    capturedAt: now,
    updatedAt: now - 1_000
  }
}

function seedStore(tombstone?: { reason: 'user' | 'pty-exit' }): void {
  useAppStore.setState({
    agentStatusByPaneKey: acceptedAgentStatuses([[PANE_KEY, workingStatus()]]),
    sleepingAgentSessionsByPaneKey: { [PANE_KEY]: workingRecord(NOW) },
    closedTerminalTabTombstonesByTabId: tombstone
      ? { [TAB_ID]: { closedAt: NOW, worktreeId: WORKSPACE, reason: tombstone.reason } }
      : {}
  })
}

function sessionStub() {
  const session = {
    cacheKey: PANE_KEY,
    executionHostId: 'local',
    pendingStartupCommand: undefined,
    getSleepingRecordForPane: (state: ReturnType<typeof useAppStore.getState>) => {
      const record = state.sleepingAgentSessionsByPaneKey[PANE_KEY]
      return record ? { record } : null
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: findColdRestoreResumeSource only reads these four members of the pane session.
  return session as unknown as Parameters<typeof findColdRestoreResumeSource>[0]
}

describe('a cold restore of a pane whose tab was closed', () => {
  it('resumes a live agent whose tab is gone without a close', () => {
    seedStore()
    expect(findColdRestoreResumeSource(sessionStub(), useAppStore.getState())).not.toBeNull()
  })

  it('never resumes once the tab was closed on purpose', () => {
    seedStore({ reason: 'user' })
    expect(findColdRestoreResumeSource(sessionStub(), useAppStore.getState())).toBeNull()
  })

  it('still resumes when the tab closed because its process exited', () => {
    seedStore({ reason: 'pty-exit' })
    expect(findColdRestoreResumeSource(sessionStub(), useAppStore.getState())).not.toBeNull()
  })
})
