import { expect, it } from 'vitest'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import {
  toRuntimeExecutionHostId,
  toSshExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import type { Repo } from '../../../shared/repository/repo-types'
import { hostWorktreeTarget } from '../../../shared/worktree/host-qualified-identity'
import {
  createAutomationRun,
  snapshotAutomationRunWorkspaceDisplayName,
  type AutomationRunOperations
} from './automation-run-operations'

const slot = Date.parse('2026-11-30T09:30:00Z')

const automation: Automation = {
  id: 'a1',
  name: 'Every half hour',
  prompt: 'Check',
  precheck: null,
  agentId: 'claude',
  projectId: 'r1',
  executionTargetType: 'local',
  executionTargetId: 'local',
  schedulerOwner: 'local_host_service',
  workspaceMode: 'existing',
  workspaceId: 'r1::wt1',
  baseBranch: null,
  reuseSession: false,
  rrule: '*/30 * * * *',
  dtstart: slot,
  timezone: 'UTC',
  timezoneExplicit: true,
  enabled: true,
  nextRunAt: slot,
  missedRunPolicy: 'run_once_within_grace',
  missedRunGraceMinutes: 720,
  createdAt: slot,
  updatedAt: slot
}

it('keeps a scheduled run distinct from a Run Now row at the same timestamp', () => {
  const operations: AutomationRunOperations = {
    state: getDefaultPersistedState('/home/test'),
    flush: () => {},
    recordManualRun: () => {},
    getWorkspaceDisplayName: () => null
  }

  const manual = createAutomationRun(operations, automation, slot, 'manual')
  const scheduled = createAutomationRun(operations, automation, slot, 'scheduled')

  expect(scheduled.id).not.toBe(manual.id)
  expect(scheduled.trigger).toBe('scheduled')
  expect(createAutomationRun(operations, automation, slot, 'scheduled').id).toBe(scheduled.id)
})

it('uses automation host evidence before twin fallback when snapshotting legacy hostless runs', () => {
  const sshHostId = toSshExecutionHostId('ssh-1')
  const runtimeHostId = toRuntimeExecutionHostId('env-1')
  const state = getDefaultPersistedState('/home/test')
  const localRepo: Repo = {
    id: 'r1',
    path: '/repo',
    displayName: 'Local Repo',
    badgeColor: '#000',
    addedAt: slot
  }
  state.repos = [localRepo]
  state.automations = [
    { ...automation, id: 'a-local', projectId: 'r1', workspaceId: 'r1::/repo', runContext: null },
    {
      ...automation,
      id: 'a-ssh-twin',
      projectId: 'r1',
      executionTargetType: 'ssh',
      executionTargetId: 'ssh-1',
      schedulerOwner: 'ssh_bridge',
      workspaceId: 'r1::/repo',
      runContext: null
    },
    {
      ...automation,
      id: 'a-stamped-ssh',
      projectId: 'r1',
      workspaceId: 'r1::/repo',
      runContext: {
        kind: 'workspace-run',
        projectId: 'r1',
        hostId: sshHostId,
        projectHostSetupId: 'r1::ssh:ssh-1',
        repoId: 'r1',
        path: '/repo'
      }
    },
    {
      ...automation,
      id: 'a-orphaned-local',
      projectId: 'r-gone',
      workspaceId: 'r-gone::/gone',
      runContext: null
    },
    {
      ...automation,
      id: 'a-runtime-ssh',
      projectId: 'r-rt',
      executionTargetType: 'ssh',
      executionTargetId: 'ssh-1',
      schedulerOwner: 'remote_host_service',
      workspaceId: 'r-rt::/srv/rt',
      runContext: null
    }
  ]

  const makeLegacyRun = (overrides: Partial<AutomationRun> & { id: string }): AutomationRun => ({
    automationId: 'a-local',
    runContext: null,
    sourceContext: null,
    title: 'Run 1',
    scheduledFor: slot,
    status: 'completed',
    trigger: 'scheduled',
    workspaceId: 'r1::/repo',
    workspaceDisplayName: 'Original',
    sessionKind: 'terminal',
    chatSessionId: null,
    terminalSessionId: null,
    terminalPaneKey: null,
    terminalPtyId: null,
    outputSnapshot: null,
    precheckResult: null,
    usage: null,
    error: null,
    startedAt: slot,
    dispatchedAt: slot,
    createdAt: slot,
    ...overrides
  })

  state.automationRuns = [
    makeLegacyRun({ id: 'local-twin', automationId: 'a-local' }),
    makeLegacyRun({ id: 'missing-automation-twin', automationId: 'deleted' }),
    makeLegacyRun({ id: 'ssh-twin', automationId: 'a-ssh-twin' }),
    makeLegacyRun({ id: 'stamped-ssh', automationId: 'a-stamped-ssh' }),
    makeLegacyRun({
      id: 'orphaned-local',
      automationId: 'a-orphaned-local',
      workspaceId: 'r-gone::/gone'
    }),
    makeLegacyRun({
      id: 'runtime-ssh',
      automationId: 'a-runtime-ssh',
      workspaceId: 'r-rt::/srv/rt'
    }),
    makeLegacyRun({
      id: 'folder-ws',
      automationId: 'a-local',
      workspaceId: 'folder:11111111-1111-4111-8111-111111111111'
    })
  ]

  const operations: AutomationRunOperations = {
    state,
    flush: () => {},
    recordManualRun: () => {},
    getWorkspaceDisplayName: () => null
  }

  expect(
    snapshotAutomationRunWorkspaceDisplayName(
      operations,
      hostWorktreeTarget({ id: 'r1::/repo', hostId: sshHostId }),
      'SSH Twin Name'
    )
  ).toBe(2)
  expect(
    snapshotAutomationRunWorkspaceDisplayName(
      operations,
      hostWorktreeTarget({ id: 'r-gone::/gone', hostId: sshHostId }),
      'Wrong SSH Name'
    )
  ).toBe(0)
  expect(
    snapshotAutomationRunWorkspaceDisplayName(
      operations,
      hostWorktreeTarget({ id: 'r-rt::/srv/rt', hostId: sshHostId }),
      'Wrong SSH For Runtime'
    )
  ).toBe(0)
  expect(
    snapshotAutomationRunWorkspaceDisplayName(
      operations,
      hostWorktreeTarget({ id: 'r-rt::/srv/rt', hostId: runtimeHostId }),
      'Runtime Name'
    )
  ).toBe(1)
  expect(
    snapshotAutomationRunWorkspaceDisplayName(
      operations,
      hostWorktreeTarget({ id: 'folder:11111111-1111-4111-8111-111111111111', hostId: sshHostId }),
      'Renamed Folder'
    )
  ).toBe(1)

  const nameOf = (id: string) =>
    state.automationRuns.find((run) => run.id === id)?.workspaceDisplayName

  expect(nameOf('local-twin')).toBe('Original')
  expect(nameOf('missing-automation-twin')).toBe('Original')
  expect(nameOf('ssh-twin')).toBe('SSH Twin Name')
  expect(nameOf('stamped-ssh')).toBe('SSH Twin Name')
  expect(nameOf('orphaned-local')).toBe('Original')
  expect(nameOf('runtime-ssh')).toBe('Runtime Name')
  expect(nameOf('folder-ws')).toBe('Renamed Folder')
})
