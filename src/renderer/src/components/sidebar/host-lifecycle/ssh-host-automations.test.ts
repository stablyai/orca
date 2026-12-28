import { expect, it } from 'vitest'
import { projectAutomationList } from '../../../../../shared/automations/ownership/automation-list-scope'
import type { Automation } from '../../../../../shared/automations/automation-definition'
import { countAutomationsOnSshHosts } from './ssh-host-automations'

function automation(id: string, overrides: Partial<Automation> = {}): Automation {
  return {
    id,
    name: id,
    prompt: 'Report',
    precheck: null,
    agentId: 'claude',
    projectId: 'repo-local',
    executionTargetType: 'local',
    executionTargetId: 'local',
    schedulerOwner: 'local_host_service',
    workspaceMode: 'new_per_run',
    workspaceId: null,
    baseBranch: null,
    reuseSession: false,
    timezone: 'UTC',
    rrule: 'FREQ=DAILY',
    dtstart: 0,
    enabled: true,
    nextRunAt: 0,
    missedRunPolicy: 'run_once_within_grace',
    missedRunGraceMinutes: 720,
    createdAt: 0,
    updatedAt: 0,
    ...overrides
  }
}

const onHost = (targetId: string): Partial<Automation> => ({
  executionTargetType: 'ssh',
  executionTargetId: targetId
})

it('counts the automations a removed SSH host takes with it, and no others', () => {
  const folderPinned = automation('folder-on-a', { workspaceId: 'folder:on-a' })
  const listed = projectAutomationList(
    [
      automation('project-on-a', onHost('a')),
      // Stored as local; its folder workspace is what puts it on the host.
      folderPinned,
      automation('paused-on-a', { ...onHost('a'), enabled: false }),
      automation('already-orphaned', { ...onHost('a'), executionTargetGeneration: 1 }),
      automation('on-b', onHost('b')),
      automation('local')
    ],
    {
      sshTargetGeneration: () => 2,
      repoConnectionId: () => null,
      workspaceHost: (entry) =>
        entry === folderPinned ? { kind: 'ssh', targetId: 'a' } : { kind: 'unpinned' }
    }
  )

  expect(countAutomationsOnSshHosts(listed, ['a'])).toBe(2)
  expect(countAutomationsOnSshHosts(listed, ['a', 'b'])).toBe(3)
  expect(countAutomationsOnSshHosts(listed, ['c'])).toBe(0)
})
