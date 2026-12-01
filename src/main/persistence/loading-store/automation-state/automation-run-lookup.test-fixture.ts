import type { Automation } from '../../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../../shared/automations/history/automation-run'
import { toSshExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { getDefaultPersistedState } from '../../../../shared/orca-profiles/constants'
import { Store } from '../store'

export function automation(id: string): Automation {
  return {
    id,
    name: 'Daily',
    prompt: 'Run.',
    precheck: null,
    agentId: 'claude',
    projectId: '',
    executionTargetType: 'local',
    executionTargetId: 'local',
    schedulerOwner: 'local_host_service',
    workspaceMode: 'existing',
    workspaceId: null,
    baseBranch: null,
    reuseSession: false,
    rrule: 'FREQ=DAILY',
    dtstart: 1,
    timezone: 'UTC',
    timezoneExplicit: true,
    enabled: false,
    nextRunAt: 1,
    missedRunPolicy: 'run_once_within_grace',
    missedRunGraceMinutes: 60,
    createdAt: 1,
    updatedAt: 1
  }
}

export function run(
  index: number,
  automationId: string,
  status: AutomationRun['status']
): AutomationRun {
  return {
    id: `run-${index}`,
    automationId,
    title: `Run ${index}`,
    scheduledFor: index,
    status,
    trigger: 'scheduled',
    workspaceId: null,
    sessionKind: 'terminal',
    chatSessionId: null,
    terminalSessionId: null,
    terminalPaneKey: null,
    terminalPtyId: null,
    outputSnapshot: null,
    precheckResult: null,
    usage: null,
    error: null,
    startedAt: index,
    dispatchedAt: index,
    createdAt: index
  }
}

export function sshRunContext(): NonNullable<AutomationRun['runContext']> {
  return {
    kind: 'workspace-run',
    projectId: 'project',
    hostId: toSshExecutionHostId('old-target'),
    projectHostSetupId: 'setup',
    repoId: 'repo',
    path: '/workspace'
  }
}

export function loadRunStore(
  automations: Automation[],
  automationRuns: AutomationRun[] = []
): Store {
  return new Store({
    serializedState: JSON.stringify({
      ...getDefaultPersistedState('/'),
      automations,
      automationRuns
    })
  })
}
