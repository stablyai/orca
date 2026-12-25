import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SleepingAgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-resume'

const { launchedPaneKeys, launchSleepingAgentSession } = vi.hoisted(() => {
  const launchedPaneKeys: string[] = []
  return {
    launchedPaneKeys,
    launchSleepingAgentSession: vi.fn((record: { paneKey: string }) => {
      launchedPaneKeys.push(record.paneKey)
      return true
    })
  }
})

vi.mock('@/store/index', async () => {
  const { createTestStore } = await import('@/store/testing/app-store-test-fixture')
  return { useAppStore: createTestStore() }
})
vi.mock('./sleeping-agent-session-launch', () => ({ launchSleepingAgentSession }))

import { useAppStore } from '@/store/index'
import {
  setWindowOwnershipSnapshot,
  workspaceIdentityForRenderer
} from '@/lib/workspace/ownership/window-ownership-client'
import { resumeSleepingAgentSessionsForWorktree } from './resume-sleeping-agent-session'

const WORKSPACE = 'folder:closed-tab-resume'
const TAB_ID = '7d0f3a52-6c1e-4b8a-9f2d-3e5b8c1a4d70'
const PANE_KEY = `${TAB_ID}:1b9e4c27-8a3d-4f60-b5e2-9c7d0a6f3e18`
const SIBLING_PANE_KEY = '2a6c9e14-3b7d-4e85-a0f1-6d2b8c5e9a37:4f1d7b3a-9c2e-4a68-8b5f-0e3c6a9d2b71'
const NOW = 1_767_225_600_000

function workingRecord(now: number, paneKey = PANE_KEY): SleepingAgentSessionRecord {
  return {
    paneKey,
    worktreeId: WORKSPACE,
    agent: 'claude',
    providerSession: { key: 'session_id', id: 'closed-tab-conversation' },
    prompt: 'keep going',
    state: 'working',
    origin: 'live',
    capturedAt: now,
    updatedAt: now - 1_000
  }
}

function closeTab(reason: 'user' | 'pty-exit'): void {
  useAppStore.setState({
    closedTerminalTabTombstonesByTabId: {
      [TAB_ID]: { closedAt: NOW, worktreeId: WORKSPACE, reason }
    }
  })
}

function sleepAgentInFolder(connectionId: string | null): void {
  useAppStore.setState({
    folderWorkspaces: [
      {
        id: WORKSPACE.slice('folder:'.length),
        projectGroupId: 'group',
        name: 'closed-tab-resume',
        folderPath: '/work/closed-tab-resume',
        connectionId,
        linkedTask: null,
        comment: '',
        isArchived: false,
        isUnread: false,
        isPinned: false,
        sortOrder: 0,
        lastActivityAt: NOW,
        createdAt: NOW,
        updatedAt: NOW
      }
    ],
    sleepingAgentSessionsByPaneKey: {
      [PANE_KEY]: { ...workingRecord(NOW), origin: 'worktree-sleep' }
    }
  })
}

describe('resume sweep and a tab the user closed', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    launchedPaneKeys.length = 0
    useAppStore.setState({
      sleepingAgentSessionsByPaneKey: { [PANE_KEY]: workingRecord(NOW) },
      closedTerminalTabTombstonesByTabId: {}
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
  })

  it('reopens a working agent whose tab is gone without a close', () => {
    expect(resumeSleepingAgentSessionsForWorktree(WORKSPACE)).toBe(1)
    expect(launchedPaneKeys).toEqual([PANE_KEY])
  })

  it('never reopens it once the tab was closed, and forgets the record', () => {
    closeTab('user')

    expect(resumeSleepingAgentSessionsForWorktree(WORKSPACE)).toBe(0)
    expect(launchedPaneKeys).toEqual([])
    expect(useAppStore.getState().sleepingAgentSessionsByPaneKey[PANE_KEY]).toBeUndefined()
  })

  it('still reopens an older sibling of the same conversation', () => {
    useAppStore.setState({
      sleepingAgentSessionsByPaneKey: {
        [SIBLING_PANE_KEY]: workingRecord(NOW - 5_000, SIBLING_PANE_KEY),
        [PANE_KEY]: workingRecord(NOW)
      }
    })
    closeTab('user')

    expect(resumeSleepingAgentSessionsForWorktree(WORKSPACE)).toBe(1)
    expect(launchedPaneKeys).toEqual([SIBLING_PANE_KEY])
  })

  it('still reopens an agent whose tab closed because its process exited', () => {
    closeTab('pty-exit')

    expect(resumeSleepingAgentSessionsForWorktree(WORKSPACE)).toBe(1)
    expect(launchedPaneKeys).toEqual([PANE_KEY])
  })

  it.each([
    { hostId: 'local', connectionId: null },
    { hostId: 'ssh:box', connectionId: 'box' }
  ] as const)('leaves a slept agent on $hostId to the tab window that shows its tab', (host) => {
    sleepAgentInFolder(host.connectionId)
    const splitByWorkspace = {
      [workspaceIdentityForRenderer(WORKSPACE, host.hostId)]: [
        { windowKey: 'win-tabs', tabIds: [TAB_ID] }
      ]
    }
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {}, splitByWorkspace })

    expect(resumeSleepingAgentSessionsForWorktree(WORKSPACE)).toBe(0)
    expect(useAppStore.getState().sleepingAgentSessionsByPaneKey[PANE_KEY]).toBeDefined()

    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
    expect(resumeSleepingAgentSessionsForWorktree(WORKSPACE)).toBe(1)
  })

  it('leaves a slept agent to the main window when a tab window does not show its tab', () => {
    sleepAgentInFolder(null)
    vi.stubGlobal('window', { api: { ownership: { windowKey: 'win-tabs', windowKind: 'tab' } } })
    const splitByWorkspace = {
      [workspaceIdentityForRenderer(WORKSPACE, 'local')]: [
        { windowKey: 'win-tabs', tabIds: ['popped-out-tab'] }
      ]
    }
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {}, splitByWorkspace })

    expect(resumeSleepingAgentSessionsForWorktree(WORKSPACE)).toBe(0)
    expect(launchedPaneKeys).toEqual([])
    expect(useAppStore.getState().sleepingAgentSessionsByPaneKey[PANE_KEY]).toBeDefined()
  })
})
