// #83718: listing automations compared their folder's path with every repo's again for each automation.
import { expect, it } from 'vitest'
import type { Automation } from '../../../shared/automations/automation-definition'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { listAutomationsForScope } from './automation-owner-projection'

const SHARED = {
  name: 'job',
  prompt: 'Run.',
  precheck: null,
  agentId: 'claude',
  projectId: 'local',
  executionTargetType: 'local',
  executionTargetId: 'local',
  schedulerOwner: 'local_host_service',
  workspaceMode: 'existing',
  workspaceId: folderWorkspaceKey('on-ssh'),
  baseBranch: null,
  reuseSession: false,
  rrule: 'FREQ=DAILY',
  dtstart: 0,
  timezone: 'UTC',
  enabled: true,
  nextRunAt: 0,
  missedRunPolicy: 'run_once_within_grace',
  missedRunGraceMinutes: 720,
  createdAt: 0,
  updatedAt: 0
} satisfies Omit<Automation, 'id'>

function listJobs(count: number) {
  const state = getDefaultPersistedState('/home/test')
  let pathReads = 0
  const repo = { badgeColor: '#000', addedAt: 0 }
  state.repos = [
    { ...repo, id: 'local', displayName: 'local', path: '/work/app' },
    {
      ...repo,
      id: 'remote',
      displayName: 'remote',
      connectionId: 'ssh-1',
      get path() {
        pathReads += 1
        return '/remote/app'
      }
    }
  ]
  state.sshTargets = [
    { id: 'ssh-1', label: 'One', host: 'one', port: 22, username: 'test', generation: 7 }
  ]
  // Only the path of the repo inside it says that this folder is on the SSH host.
  state.folderWorkspaces = [
    {
      id: 'on-ssh',
      projectGroupId: 'none',
      name: 'on-ssh',
      folderPath: '/remote',
      linkedTask: null,
      comment: '',
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 0,
      createdAt: 0,
      updatedAt: 0
    }
  ]
  state.automations = Array.from({ length: count }, (_, index) => ({ ...SHARED, id: `${index}` }))
  const { result } = listAutomationsForScope({
    state,
    storageAuthority: 'runtime',
    listAutomations: (current) => current.automations,
    cache: null
  })
  return { pathReads, selectors: result.items.map((item) => item.selector) }
}

it('compares a folder with the repos once, however many automations run in it', () => {
  const one = listJobs(1)
  const many = listJobs(50)

  expect(many.selectors).toEqual(
    Array.from({ length: 50 }, () => ({ kind: 'ssh', targetId: 'ssh-1', targetGeneration: 7 }))
  )
  expect(one.pathReads).toBeGreaterThan(0)
  expect(many.pathReads).toBe(one.pathReads)
})
