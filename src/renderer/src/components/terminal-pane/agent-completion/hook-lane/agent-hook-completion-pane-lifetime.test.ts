import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { createGlobalSettingsFixture } from '../../../../../../shared/settings/global-settings-test-fixture'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { resolveTerminalNotificationOwner } from '@/attention/notification-subject-owner'
import {
  hookLaneCanAnnouncePaneTurnEnd,
  observeAgentHookCompletionForNotification,
  resetAgentHookCompletionNotificationCoordinators,
  syncAgentHookCompletionNotificationSettings
} from './agent-hook-completion-notifications'
import {
  paneCanReceiveHookCompletion,
  paneHasLiveHookOwner,
  resolveRuntimeBackedWorktreeOwner
} from './agent-hook-completion-pane-lifetime'
import { hookTurnEndEvidence } from './agent-hook-turn-end-capability'
import { createTerminalAttentionSurface } from '../../notifications/terminal-attention-surface'

const REMOTE_WORKTREE_ID = 'repo-1::/remote/repo/wt-1'
const REMOTE_TAB_ID = 'tab-remote-1'
const REMOTE_LEAF_ID = '11111111-1111-4111-8111-111111111111'
const REMOTE_PANE_KEY = `${REMOTE_TAB_ID}:${REMOTE_LEAF_ID}`

function makeRemoteWorktree(overrides: Partial<Worktree> = {}): Worktree {
  return {
    id: REMOTE_WORKTREE_ID,
    repoId: 'repo-1',
    hostId: 'runtime:mini',
    runtimeOwnerEnvironmentId: 'mini',
    path: '/remote/repo/wt-1',
    head: 'abc123',
    branch: 'main',
    isBare: false,
    isMainWorktree: true,
    displayName: 'wt-1',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1_000,
    ...overrides
  }
}

function makeStatusEntry(overrides: Partial<AgentStatusEntry> = {}): AgentStatusEntry {
  return {
    paneKey: REMOTE_PANE_KEY,
    state: 'working',
    prompt: 'check remote',
    agentType: 'grok',
    terminalTitle: 'Grok',
    updatedAt: 1_000,
    stateStartedAt: 1_000,
    stateHistory: [],
    worktreeId: REMOTE_WORKTREE_ID,
    connectionId: 'runtime:mini',
    terminalHandle: 'term-remote-1',
    ...overrides
  }
}

describe('remote unplaced runtime-backed pane hook completion liveness', () => {
  const initialState = useAppStore.getState()

  beforeEach(() => {
    resetAgentHookCompletionNotificationCoordinators()
    useAppStore.setState({
      settings: createGlobalSettingsFixture(),
      tabsByWorktree: {},
      ptyIdsByTabId: {},
      terminalLayoutsByTabId: {},
      suppressedPtyExitIds: {},
      recentlyClosedAgentStatusTabIds: {},
      recentlyRetiredAgentStatusPaneKeys: {},
      worktreesByRepo: { 'repo-1': [makeRemoteWorktree()] },
      agentStatusByPaneKey: acceptedAgentStatuses([[REMOTE_PANE_KEY, makeStatusEntry()]])
    })
  })

  afterEach(() => {
    resetAgentHookCompletionNotificationCoordinators()
    useAppStore.setState({
      settings: initialState.settings,
      tabsByWorktree: initialState.tabsByWorktree,
      ptyIdsByTabId: initialState.ptyIdsByTabId,
      terminalLayoutsByTabId: initialState.terminalLayoutsByTabId,
      suppressedPtyExitIds: initialState.suppressedPtyExitIds,
      recentlyClosedAgentStatusTabIds: initialState.recentlyClosedAgentStatusTabIds,
      recentlyRetiredAgentStatusPaneKeys: initialState.recentlyRetiredAgentStatusPaneKeys,
      worktreesByRepo: initialState.worktreesByRepo,
      agentStatusByPaneKey: initialState.agentStatusByPaneKey
    })
  })

  it('allows hook completion tracking and attention admission for an unplaced runtime-backed remote pane while its host worktree exists', () => {
    expect(paneCanReceiveHookCompletion(REMOTE_PANE_KEY)).toBe(true)
    expect(paneHasLiveHookOwner(REMOTE_PANE_KEY)).toBe(true)

    observeAgentHookCompletionForNotification({
      paneKey: REMOTE_PANE_KEY,
      worktreeId: REMOTE_WORKTREE_ID,
      payload: {
        state: 'working',
        prompt: 'check remote',
        agentType: 'grok',
        stateStartedAt: 1_000
      }
    })
    expect(hookLaneCanAnnouncePaneTurnEnd(REMOTE_PANE_KEY)).toBe(true)

    const surface = createTerminalAttentionSurface(useAppStore.getState())
    const subject = { workspaceId: REMOTE_WORKTREE_ID, surfaceKey: REMOTE_PANE_KEY }
    expect(
      surface.admitSurface(subject, { hasLiveSession: false, hasFreshActivityEvidence: true })
    ).toEqual({
      admitted: true,
      groupId: REMOTE_TAB_ID
    })
    expect(
      surface.admitSurface(subject, { hasLiveSession: true, hasFreshActivityEvidence: true })
    ).toEqual({
      admitted: true,
      groupId: REMOTE_TAB_ID
    })
    expect(
      surface.admitSurface(
        { workspaceId: 'repo-1::/remote/repo/other-wt', surfaceKey: REMOTE_PANE_KEY },
        { hasLiveSession: false, hasFreshActivityEvidence: true }
      )
    ).toEqual({
      admitted: false,
      cause: 'superseded-surface'
    })

    // Removing the remote worktree ends liveness and prunes the coordinator.
    useAppStore.setState({ worktreesByRepo: {} })
    expect(paneCanReceiveHookCompletion(REMOTE_PANE_KEY)).toBe(false)
    expect(paneHasLiveHookOwner(REMOTE_PANE_KEY)).toBe(false)
    expect(
      createTerminalAttentionSurface(useAppStore.getState()).admitSurface(subject, {
        hasLiveSession: false,
        hasFreshActivityEvidence: true
      })
    ).toEqual({
      admitted: false,
      cause: 'superseded-surface'
    })
    syncAgentHookCompletionNotificationSettings()
    expect(hookLaneCanAnnouncePaneTurnEnd(REMOTE_PANE_KEY)).toBe(false)
  })

  it('resolves exact host ownership when two hosts share the same worktree id and rejects local-only unplaced rows', () => {
    useAppStore.setState({
      worktreesByRepo: {
        'repo-a': [
          makeRemoteWorktree({
            repoId: 'repo-a',
            hostId: 'runtime:mini-a',
            runtimeOwnerEnvironmentId: 'mini-a'
          })
        ],
        'repo-b': [
          makeRemoteWorktree({
            repoId: 'repo-b',
            hostId: 'runtime:mini-b',
            runtimeOwnerEnvironmentId: 'mini-b'
          })
        ]
      },
      agentStatusByPaneKey: acceptedAgentStatuses([
        [REMOTE_PANE_KEY, makeStatusEntry({ connectionId: 'runtime:mini-a' })]
      ])
    })

    const state = useAppStore.getState()
    const owner = resolveRuntimeBackedWorktreeOwner(state, REMOTE_PANE_KEY, REMOTE_WORKTREE_ID)
    expect(owner).toMatchObject({
      executionHostId: 'runtime:mini-a',
      runtimeEnvironmentId: 'mini-a'
    })
    expect(
      resolveTerminalNotificationOwner(state, REMOTE_WORKTREE_ID, {
        paneKey: REMOTE_PANE_KEY,
        ...(owner ? { workspaceOwner: owner } : {})
      })
    ).toEqual(owner)

    // Local unplaced status rows (no remote connectionId) must not use the remote fallback.
    useAppStore.setState({
      agentStatusByPaneKey: acceptedAgentStatuses([
        [REMOTE_PANE_KEY, makeStatusEntry({ connectionId: null })]
      ])
    })
    expect(paneCanReceiveHookCompletion(REMOTE_PANE_KEY)).toBe(false)
    expect(paneHasLiveHookOwner(REMOTE_PANE_KEY)).toBe(false)
  })

  it('rejects unplaced panes when closed, sleeping, or lacking runtime attribution, and keeps placed PTY suppression intact', () => {
    useAppStore.setState({
      recentlyClosedAgentStatusTabIds: { [REMOTE_TAB_ID]: true }
    })
    expect(paneCanReceiveHookCompletion(REMOTE_PANE_KEY)).toBe(false)
    expect(paneHasLiveHookOwner(REMOTE_PANE_KEY)).toBe(false)

    useAppStore.setState({
      recentlyClosedAgentStatusTabIds: {},
      agentStatusByPaneKey: acceptedAgentStatuses([
        [REMOTE_PANE_KEY, makeStatusEntry({ paneSleep: { ptyId: 'pty-remote-1' } })]
      ])
    })
    expect(paneCanReceiveHookCompletion(REMOTE_PANE_KEY)).toBe(false)
    expect(paneHasLiveHookOwner(REMOTE_PANE_KEY)).toBe(false)

    useAppStore.setState({
      agentStatusByPaneKey: acceptedAgentStatuses([
        [REMOTE_PANE_KEY, makeStatusEntry({ terminalHandle: undefined, orchestration: undefined })]
      ])
    })
    expect(paneCanReceiveHookCompletion(REMOTE_PANE_KEY)).toBe(false)
    expect(paneHasLiveHookOwner(REMOTE_PANE_KEY)).toBe(false)

    useAppStore.setState({
      agentStatusByPaneKey: acceptedAgentStatuses([[REMOTE_PANE_KEY, makeStatusEntry()]]),
      tabsByWorktree: {
        [REMOTE_WORKTREE_ID]: [
          {
            id: REMOTE_TAB_ID,
            ptyId: 'pty-slept-1',
            worktreeId: REMOTE_WORKTREE_ID,
            title: 'Grok',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 1_000
          }
        ]
      },
      suppressedPtyExitIds: { 'pty-slept-1': true }
    })
    expect(paneCanReceiveHookCompletion(REMOTE_PANE_KEY)).toBe(false)

    // Unverified remote host falls back to legacy when PTY is unbound.
    expect(
      hookTurnEndEvidence(null, { turnEndDisposition: 'identified' }, 'runtime:unverified')
    ).toBe('legacy')
  })
})
