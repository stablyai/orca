import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SleepingAgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-resume'
import {
  getDefaultPersistedState,
  getDefaultWorkspaceSession
} from '../../../../../shared/orca-profiles/constants'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'
import { collectOrcadMigrationSourceWorkspaceSession } from './orcad-source-workspace-session'

const NOW = 1_800_000_000_000
const WORKTREE = 'remote-repo::/srv/repo'
const CLOSED_BY_USER = { worktreeId: WORKTREE, reason: 'user', closedAt: NOW - 1_000 } as const
const FENCED_RESUME: SleepingAgentSessionRecord & { automaticResumeBlockedBy: string } = {
  paneKey: 'open:leaf',
  tabId: 'open',
  worktreeId: WORKTREE,
  agent: 'codex',
  providerSession: { key: 'session_id', id: 'session-open' },
  prompt: 'Saved prompt',
  state: 'done',
  capturedAt: 1,
  updatedAt: 1,
  connectionId: 'ssh-prod',
  origin: 'quit',
  automaticResumeBlockedBy: 'worker-owner'
}

// Close records expire, so pin the clock they are read against.
beforeEach(() => vi.useFakeTimers({ now: NOW }))
afterEach(() => vi.useRealTimers())

function terminal(title: string): TerminalTab {
  return {
    id: 'open',
    ptyId: null,
    worktreeId: WORKTREE,
    title,
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 1
  }
}

/** The desktop and the SSH host each saved the same workspace, and the desktop's copy is older. */
function exportSplitWorkspace(
  localExtra: Partial<WorkspaceSessionState>,
  hostExtra: Partial<WorkspaceSessionState> = {}
) {
  const state = getDefaultPersistedState('/home/user')
  state.repos = [
    {
      id: 'remote-repo',
      path: '/srv/repo',
      displayName: 'Remote',
      badgeColor: '#737373',
      addedAt: 1,
      connectionId: 'ssh-prod'
    }
  ]
  state.workspaceSession = {
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: { [WORKTREE]: [terminal('old title')] },
    ...localExtra
  }
  state.workspaceSessionsByHostId = {
    'ssh:ssh-prod': {
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: { [WORKTREE]: [terminal('host title')] },
      ...hostExtra
    }
  }
  return collectOrcadMigrationSourceWorkspaceSession(
    state,
    { sshTargetId: 'ssh-prod', sshTargetGeneration: 1, targetLabel: 'Production' },
    { repositories: state.repos, projectGroups: [], folderWorkspaces: [] }
  )
}

it('moves the host copy when nothing in the desktop copy contradicts it', () => {
  const { payload, blockedItems } = exportSplitWorkspace({})
  expect(blockedItems).toEqual([])
  expect(payload?.tabsByWorktree[WORKTREE]?.map((tab) => tab.title)).toEqual(['host title'])
})

it.each([
  [
    'a worker fence only the desktop copy holds',
    { sleepingAgentSessionsByPaneKey: { [FENCED_RESUME.paneKey]: FENCED_RESUME } },
    {}
  ],
  [
    'a host tab the desktop recorded as closed',
    {
      tabsByWorktree: { [WORKTREE]: [] },
      closedTerminalTabTombstonesByTabId: { open: CLOSED_BY_USER }
    },
    {}
  ],
  [
    'a host tab the host itself recorded as closed',
    {},
    { closedTerminalTabTombstonesByTabId: { open: CLOSED_BY_USER } }
  ]
])('refuses the move over %s', (_contradiction, localExtra, hostExtra) => {
  const { payload, blockedItems } = exportSplitWorkspace(localExtra, hostExtra)
  expect(payload).toBeUndefined()
  expect(blockedItems).toHaveLength(1)
})
