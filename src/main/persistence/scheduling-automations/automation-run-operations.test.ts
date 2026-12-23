import { expect, it } from 'vitest'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  toSshExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  getDefaultPersistedState,
  getDefaultWorkspaceSession
} from '../../../shared/orca-profiles/constants'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  composeWorktreeHostIdentity,
  hostWorktreeTarget
} from '../../../shared/worktree/host-qualified-identity'
import {
  createAutomationRun,
  snapshotAutomationRunWorkspaceDisplayName,
  updateAutomationRun,
  type AutomationRunOperations
} from './automation-run-operations'
import { keptRunOutcome } from '../../automations/terminal-retention/runtime-run-session-state'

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

it('keeps a failed run outcome and last run time across terminal retention writes, stale reads included', () => {
  const state = getDefaultPersistedState('/home/test')
  const failed = makeLegacyRun({
    id: 'run-failed',
    automationId: automation.id,
    status: 'dispatch_failed',
    error: 'Provider rejected the request',
    errorCode: 'providerRejected',
    providerDetail: 'quota exceeded',
    terminalPaneKey: 'tab-1:leaf-1',
    terminalPtyId: 'pty-1'
  })
  state.automations = [{ ...automation, lastRunAt: slot }]
  state.automationRuns = [failed]
  const operations: AutomationRunOperations = {
    state,
    flush: () => {},
    recordManualRun: () => {},
    getWorkspaceDisplayName: () => null
  }
  const snapshot = {
    format: 'plain_text' as const,
    content: '$ ',
    capturedAt: slot,
    truncated: false
  }

  updateAutomationRun(operations, { ...keptRunOutcome(failed), outputSnapshot: snapshot })
  // Retention read the run before its result was recorded.
  const readWhileDispatched = { ...failed, status: 'dispatched' as const, error: null }
  const closed = updateAutomationRun(operations, {
    ...keptRunOutcome(readWhileDispatched),
    terminalPaneKey: null,
    terminalPtyId: null,
    session: { phase: 'closed', since: slot + 1, closedReason: 'idle' }
  })

  expect(closed).toMatchObject({
    status: 'dispatch_failed',
    error: 'Provider rejected the request',
    errorCode: 'providerRejected',
    providerDetail: 'quota exceeded',
    outputSnapshot: snapshot,
    session: { phase: 'closed', closedReason: 'idle' }
  })
  expect(state.automations[0]!.lastRunAt).toBe(slot)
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

it('snapshots legacy hostless runs when another host shares the project but not the workspace', () => {
  const sshHostId = toSshExecutionHostId('ssh-1')
  const state = getDefaultPersistedState('/home/test')
  const localRepo: Repo = {
    id: 'r1',
    path: '/Users/alice/app',
    displayName: 'App',
    badgeColor: '#000',
    addedAt: slot
  }
  const sshRepo: Repo = {
    id: 'r1',
    path: '/home/alice/app',
    displayName: 'App',
    badgeColor: '#000',
    addedAt: slot,
    connectionId: 'ssh-1',
    executionHostId: sshHostId
  }
  state.repos = [localRepo, sshRepo]

  const localOnlyWt = 'r1::/Users/alice/app-wt1'
  const localRoot = 'r1::/Users/alice/app'
  const metaTwinWt = 'r1::/shared/wt-meta-twin'
  const sessionTwinWt = 'r1::/shared/wt-session-twin'
  const sshOnlyWt = 'r1::/home/alice/ssh-only-wt'

  const baseWorktreeMeta = {
    comment: '',
    isUnread: false,
    sortOrder: slot,
    lastActivityAt: slot,
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isPinned: false
  }
  state.worktreeMetaByIdentity = {
    'wt2:ssh%3Assh-1:inst-1': {
      ...baseWorktreeMeta,
      instanceId: 'inst-1',
      displayName: 'SSH Twin',
      hostId: sshHostId
    },
    'wt2:local:inst-2': {
      ...baseWorktreeMeta,
      instanceId: 'inst-2',
      displayName: 'Local Twin',
      hostId: LOCAL_EXECUTION_HOST_ID
    }
  }
  state.worktreeIdentityAliases = {
    [composeWorktreeHostIdentity(sshHostId, metaTwinWt)]: ['wt2:ssh%3Assh-1:inst-1'],
    [composeWorktreeHostIdentity(LOCAL_EXECUTION_HOST_ID, metaTwinWt)]: ['wt2:local:inst-2']
  }
  state.workspaceSessionsByHostId = {
    [sshHostId]: {
      ...getDefaultWorkspaceSession(),
      defaultTerminalTabsAppliedByWorktreeId: { [sessionTwinWt]: true }
    }
  }
  state.workspaceSession = {
    ...getDefaultWorkspaceSession(),
    activeWorktreeId: sshOnlyWt,
    activeWorkspaceExecutionHostId: sshHostId,
    lastVisitedAtByWorktreeId: {
      [composeWorktreeHostIdentity(sshHostId, sshOnlyWt)]: slot
    }
  }
  state.automations = [
    {
      ...automation,
      id: 'a-local-wt',
      projectId: 'r1',
      workspaceId: localOnlyWt,
      runContext: null
    },
    {
      ...automation,
      id: 'a-local-root',
      projectId: 'r1',
      workspaceId: localRoot,
      runContext: null
    },
    {
      ...automation,
      id: 'a-meta-twin',
      projectId: 'r1',
      workspaceId: metaTwinWt,
      runContext: null
    },
    {
      ...automation,
      id: 'a-session-twin',
      projectId: 'r1',
      workspaceId: sessionTwinWt,
      runContext: null
    }
  ]

  state.automationRuns = [
    makeLegacyRun({
      id: 'local-wt-with-auto',
      automationId: 'a-local-wt',
      workspaceId: localOnlyWt
    }),
    makeLegacyRun({
      id: 'local-wt-deleted-auto',
      automationId: 'deleted',
      workspaceId: localOnlyWt
    }),
    makeLegacyRun({ id: 'local-root', automationId: 'a-local-root', workspaceId: localRoot }),
    makeLegacyRun({ id: 'meta-twin-local', automationId: 'a-meta-twin', workspaceId: metaTwinWt }),
    makeLegacyRun({ id: 'meta-twin-deleted', automationId: 'deleted', workspaceId: metaTwinWt }),
    makeLegacyRun({
      id: 'session-twin',
      automationId: 'a-session-twin',
      workspaceId: sessionTwinWt
    }),
    makeLegacyRun({ id: 'ssh-only-wt', automationId: 'deleted', workspaceId: sshOnlyWt })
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
      hostWorktreeTarget({ id: localOnlyWt, hostId: LOCAL_EXECUTION_HOST_ID }),
      'Renamed Local Worktree'
    )
  ).toBe(2)
  expect(
    snapshotAutomationRunWorkspaceDisplayName(
      operations,
      hostWorktreeTarget({ id: localRoot, hostId: LOCAL_EXECUTION_HOST_ID }),
      'Renamed Local Root'
    )
  ).toBe(1)
  expect(
    snapshotAutomationRunWorkspaceDisplayName(
      operations,
      hostWorktreeTarget({ id: metaTwinWt, hostId: LOCAL_EXECUTION_HOST_ID }),
      'Local Overwrite Blocked'
    )
  ).toBe(0)
  expect(
    snapshotAutomationRunWorkspaceDisplayName(
      operations,
      hostWorktreeTarget({ id: metaTwinWt, hostId: sshHostId }),
      'SSH Overwrite Blocked'
    )
  ).toBe(0)
  expect(
    snapshotAutomationRunWorkspaceDisplayName(
      operations,
      hostWorktreeTarget({ id: sessionTwinWt, hostId: LOCAL_EXECUTION_HOST_ID }),
      'Session Twin Blocked'
    )
  ).toBe(0)
  expect(
    snapshotAutomationRunWorkspaceDisplayName(
      operations,
      hostWorktreeTarget({ id: sshOnlyWt, hostId: sshHostId }),
      'Renamed SSH Worktree'
    )
  ).toBe(1)

  const nameOf = (id: string) =>
    state.automationRuns.find((run) => run.id === id)?.workspaceDisplayName

  expect(nameOf('local-wt-with-auto')).toBe('Renamed Local Worktree')
  expect(nameOf('local-wt-deleted-auto')).toBe('Renamed Local Worktree')
  expect(nameOf('local-root')).toBe('Renamed Local Root')
  expect(nameOf('meta-twin-local')).toBe('Original')
  expect(nameOf('meta-twin-deleted')).toBe('Original')
  expect(nameOf('session-twin')).toBe('Original')
  expect(nameOf('ssh-only-wt')).toBe('Renamed SSH Worktree')
})

it('handles environment close intents, alias anomalies, path normalization, and host encoding in workspace twin detection', () => {
  const sshHostId = toSshExecutionHostId('ssh-1')
  const runtimeRawHostId = 'runtime:wsl:ubuntu' as const
  const runtimeEncodedHostId = toRuntimeExecutionHostId('wsl:ubuntu')
  const state = getDefaultPersistedState('/home/test')
  const localRepo: Repo = {
    id: 'r1',
    path: 'C:\\repo',
    displayName: 'Repo',
    badgeColor: '#000',
    addedAt: slot
  }
  const sshRepo: Repo = {
    id: 'r1',
    path: '/srv/repo',
    displayName: 'Repo',
    badgeColor: '#000',
    addedAt: slot,
    connectionId: 'ssh-1',
    executionHostId: sshHostId
  }
  const sshOnlyRepo: Repo = {
    id: 'r-ssh',
    path: '/srv/ssh-only',
    displayName: 'SSH Only',
    badgeColor: '#000',
    addedAt: slot,
    connectionId: 'ssh-1',
    executionHostId: sshHostId
  }
  state.repos = [localRepo, sshRepo, sshOnlyRepo]

  const closeIntentWt = 'r1::/shared/wt-close-intent'
  const unhydratedAliasWt = 'r1::/shared/wt-unhydrated-alias'
  const worktreePrefixedWt = 'r1::/shared/wt-prefixed'
  const winDriveRoot = 'r1::c:/repo'
  const folderInstanceWt = 'r1::/srv/repo::workspace:11111111-1111-4111-8111-111111111111'
  const unstampedLocalMetaWt = 'r1::/shared/wt-legacy-meta'
  const unstampedSshOnlyMetaWt = 'r-ssh::/srv/ssh-only-wt'
  const copiedFocusWt = 'r1::/local/wt-copied-focus'

  const baseWorktreeMeta = {
    comment: '',
    isUnread: false,
    sortOrder: slot,
    lastActivityAt: slot,
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isPinned: false
  }
  state.worktreeMeta = {
    [unstampedLocalMetaWt]: { ...baseWorktreeMeta, displayName: 'Legacy Local' },
    [unstampedSshOnlyMetaWt]: { ...baseWorktreeMeta, displayName: 'Legacy SSH Only' }
  }
  state.worktreeIdentityAliases = {
    [composeWorktreeHostIdentity(sshHostId, unhydratedAliasWt)]: ['wt2:ssh%3Assh-1:missing']
  }
  state.automations = [
    {
      ...automation,
      id: 'a-ssh-prefixed',
      projectId: 'r1',
      executionTargetType: 'ssh',
      executionTargetId: 'ssh-1',
      schedulerOwner: 'ssh_bridge',
      workspaceId: `worktree:${worktreePrefixedWt}`,
      runContext: null
    }
  ]
  state.workspaceSession = {
    ...getDefaultWorkspaceSession(),
    clientHostedBrowserCloseIntentsByEnvironment: {
      'wsl:ubuntu': [
        {
          browserPageId: 'p1',
          worktreeId: closeIntentWt,
          closedAt: slot
        }
      ]
    }
  }
  state.workspaceSessionsByHostId = {
    [sshHostId]: {
      ...getDefaultWorkspaceSession(),
      activeWorktreeId: copiedFocusWt,
      activeWorkspaceExecutionHostId: null
    }
  }

  state.automationRuns = [
    makeLegacyRun({ id: 'close-intent', automationId: 'deleted', workspaceId: closeIntentWt }),
    makeLegacyRun({
      id: 'unhydrated-alias',
      automationId: 'deleted',
      workspaceId: unhydratedAliasWt
    }),
    makeLegacyRun({
      id: 'worktree-prefixed',
      automationId: 'deleted',
      workspaceId: worktreePrefixedWt
    }),
    makeLegacyRun({ id: 'win-drive-root', automationId: 'deleted', workspaceId: winDriveRoot }),
    makeLegacyRun({
      id: 'folder-instance',
      automationId: 'deleted',
      workspaceId: folderInstanceWt
    }),
    makeLegacyRun({
      id: 'unstamped-local-meta',
      automationId: 'deleted',
      workspaceId: unstampedLocalMetaWt
    }),
    makeLegacyRun({
      id: 'unstamped-ssh-only-meta',
      automationId: 'deleted',
      workspaceId: unstampedSshOnlyMetaWt
    }),
    makeLegacyRun({ id: 'copied-focus', automationId: 'deleted', workspaceId: copiedFocusWt })
  ]

  const operations: AutomationRunOperations = {
    state,
    flush: () => {},
    recordManualRun: () => {},
    getWorkspaceDisplayName: () => null
  }

  // Runtime close intent in local workspaceSession blocks local, but does not self-block the owning runtime host (even with raw vs percent-encoded hostId).
  expect(
    snapshotAutomationRunWorkspaceDisplayName(
      operations,
      hostWorktreeTarget({ id: closeIntentWt, hostId: LOCAL_EXECUTION_HOST_ID }),
      'Blocked Local'
    )
  ).toBe(0)
  expect(
    snapshotAutomationRunWorkspaceDisplayName(
      operations,
      hostWorktreeTarget({ id: closeIntentWt, hostId: runtimeRawHostId }),
      'Runtime Close Intent Renamed'
    )
  ).toBe(1)
  expect(
    snapshotAutomationRunWorkspaceDisplayName(
      operations,
      hostWorktreeTarget({ id: closeIntentWt, hostId: runtimeEncodedHostId }),
      'Runtime Encoded Renamed'
    )
  ).toBe(1)

  // Unhydrated other-host alias and worktree:-prefixed automation both block local.
  expect(
    snapshotAutomationRunWorkspaceDisplayName(
      operations,
      hostWorktreeTarget({ id: unhydratedAliasWt, hostId: LOCAL_EXECUTION_HOST_ID }),
      'Blocked Unhydrated'
    )
  ).toBe(0)
  expect(
    snapshotAutomationRunWorkspaceDisplayName(
      operations,
      hostWorktreeTarget({ id: worktreePrefixedWt, hostId: LOCAL_EXECUTION_HOST_ID }),
      'Blocked Prefixed'
    )
  ).toBe(0)

  // Windows path casing/separator matches local root C:\repo; folder workspace instance UUID stays distinct from /srv/repo root.
  expect(
    snapshotAutomationRunWorkspaceDisplayName(
      operations,
      hostWorktreeTarget({ id: winDriveRoot, hostId: sshHostId }),
      'Blocked Win Root'
    )
  ).toBe(0)
  expect(
    snapshotAutomationRunWorkspaceDisplayName(
      operations,
      hostWorktreeTarget({ id: folderInstanceWt, hostId: LOCAL_EXECUTION_HOST_ID }),
      'Renamed Folder Instance'
    )
  ).toBe(1)

  // Legacy unstamped worktreeMeta blocks SSH only when local also owns the repo, not for an SSH-only repo.
  expect(
    snapshotAutomationRunWorkspaceDisplayName(
      operations,
      hostWorktreeTarget({ id: unstampedLocalMetaWt, hostId: sshHostId }),
      'Blocked Legacy Local'
    )
  ).toBe(0)
  expect(
    snapshotAutomationRunWorkspaceDisplayName(
      operations,
      hostWorktreeTarget({ id: unstampedSshOnlyMetaWt, hostId: sshHostId }),
      'Renamed SSH Only'
    )
  ).toBe(1)

  // Unstamped global activeWorktreeId on a non-local partition does not block local.
  expect(
    snapshotAutomationRunWorkspaceDisplayName(
      operations,
      hostWorktreeTarget({ id: copiedFocusWt, hostId: LOCAL_EXECUTION_HOST_ID }),
      'Renamed Copied Focus'
    )
  ).toBe(1)
})
