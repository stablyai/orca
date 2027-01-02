import {
  automationHostReselectionMessage,
  type AutomationCapturedOwner
} from './automation-captured-owner'
import type { Automation } from '#shared/automations/automation-definition'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import { isWorktreeRetiredByRemoval } from '#shared/worktree/removal/removal-visibility'
import {
  setupHostMatchesRunContext,
  repoHostMatchesRunContext
} from './automation-run-context-host-match'
import { evaluateRuntimeStatusCompat } from '#shared/remote-runtime/protocol/protocol-compat'
import { runtimeServerLabel } from '@/runtime/rpc/compatibility/runtime-protocol-compat'
import { describeRuntimeCompatBlock } from '@/runtime/hosts/display/runtime-host-copy'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { AutomationHostTarget } from './automation-host-client'
import type { SshConnectionState } from '#shared/remote-runtime/ssh/ssh-types'
import type { ProjectHostSetup } from '#shared/project/project-types'
import type { Repo } from '#shared/repository/repo-types'
import type { RuntimeEnvironmentStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import type { Worktree } from '#shared/worktree/types'
import type { RuntimeEnvironmentSshBucket } from '../../../store/slices/ssh/runtime-environment-ssh'

import type { AutomationTargetAvailability } from './automation-target-availability-types'
import { projectHostSetupStateCopy } from '../runs/automation-run-error-copy'

type AutomationTargetAvailabilityArgs = {
  automation: Automation
  capturedOwner?: AutomationCapturedOwner
  repo: Repo | null | undefined
  workspace: Worktree | null | undefined
  projectHostSetups: readonly ProjectHostSetup[]
  sshConnectionStates: ReadonlyMap<string, Pick<SshConnectionState, 'status'>>
  sshStateByEnvironment?: ReadonlyMap<string, RuntimeEnvironmentSshBucket>
  runtimeStatusByEnvironmentId?: ReadonlyMap<string, RuntimeEnvironmentStatus>
  automationHostTarget?: AutomationHostTarget | null
}

export function getAutomationTargetAvailability(
  {
    automation,
    capturedOwner,
    repo,
    workspace,
    projectHostSetups,
    sshConnectionStates,
    sshStateByEnvironment,
    runtimeStatusByEnvironmentId,
    automationHostTarget
  }: AutomationTargetAvailabilityArgs,
  t: Translate = translate
): AutomationTargetAvailability {
  // A bot run needs no project; the host checks the bot itself and refuses a deleted or paused one.
  if (automation.bot) {
    return { canRunNow: true, reason: 'available', message: null }
  }
  const reselection = automationHostReselectionMessage(capturedOwner, t)
  if (reselection) {
    return unavailable('host-reselection', reselection)
  }
  if (!repo) {
    return unavailable(
      'missing-project',
      t(
        'auto.components.automations.automationTargetAvailability.missingProject',
        'The target project is no longer available.'
      )
    )
  }

  const savedHostProblem =
    automation.runContext &&
    getSavedRunHostProblem(
      automation.runContext,
      { repo, projectHostSetups, runtimeStatusByEnvironmentId, automationHostTarget },
      t
    )
  if (savedHostProblem) {
    return savedHostProblem
  }
  if (
    automation.workspaceMode === 'existing' &&
    (!workspace || isWorktreeRetiredByRemoval(workspace))
  ) {
    return unavailable(
      'missing-workspace',
      t(
        'auto.components.automations.automationTargetAvailability.missingWorkspace',
        'The target workspace is no longer available.'
      )
    )
  }

  const sshTargetId = getAutomationSshTargetId(automation, repo)
  if (!sshTargetId) {
    return { canRunNow: true, reason: 'available', message: null }
  }

  return getSshHostAvailability(
    getSshTargetStatus(sshTargetId, {
      automationHostTarget,
      sshConnectionStates,
      sshStateByEnvironment
    }),
    t
  )
}

/** Why the host and project setup saved with the automation cannot run it now; null when they can. */
function getSavedRunHostProblem(
  runContext: NonNullable<Automation['runContext']>,
  {
    repo,
    projectHostSetups,
    runtimeStatusByEnvironmentId,
    automationHostTarget
  }: Pick<
    AutomationTargetAvailabilityArgs,
    'projectHostSetups' | 'runtimeStatusByEnvironmentId' | 'automationHostTarget'
  > & { repo: Repo },
  t: Translate
): AutomationTargetAvailability | null {
  const parsedHost = parseExecutionHostId(runContext.hostId)
  if (parsedHost?.kind === 'runtime') {
    const runtimeAvailability = getRuntimeAutomationAvailability(
      parsedHost.environmentId,
      runtimeStatusByEnvironmentId,
      t
    )
    if (!runtimeAvailability.canRunNow) {
      return runtimeAvailability
    }
  }
  const setups = projectHostSetups.filter(
    (candidate) =>
      candidate.id === runContext.projectHostSetupId &&
      candidate.repoId === runContext.repoId &&
      candidate.path === runContext.path &&
      setupHostMatchesRunContext(candidate, runContext.hostId, automationHostTarget)
  )
  const setup = setups.length === 1 ? setups[0] : undefined
  if (!setup) {
    return projectHostSetups.some((candidate) => candidate.id === runContext.projectHostSetupId)
      ? hostMismatch(t)
      : unavailable(
          'missing-project-host-setup',
          t(
            'automations.runFailures.projectSetupMissing',
            'Project is not set up on the selected automation host anymore.'
          )
        )
  }
  if (setup.setupState !== 'ready') {
    return unavailable(
      'project-host-setup-not-ready',
      projectHostSetupStateCopy(setup.setupState, t) ??
        t(
          'auto.components.automations.automationTargetAvailability.projectSetupNotReady',
          'Project setup on the selected automation host is {{setupState}}.',
          { setupState: setup.setupState }
        )
    )
  }
  // Derived project IDs upgrade repo→git→github; preserve saved targets by stable repoId/path/host instead.
  const setupMatchesContext =
    setup.repoId === runContext.repoId &&
    setup.path === runContext.path &&
    setupHostMatchesRunContext(setup, runContext.hostId, automationHostTarget)
  const repoMatchesContext =
    runContext.repoId === repo.id &&
    runContext.path === repo.path &&
    repoHostMatchesRunContext(repo, runContext.hostId, automationHostTarget)
  return setupMatchesContext && repoMatchesContext ? null : hostMismatch(t)
}

/** An SSH host known through a paired server counts only once that server has listed its targets. */
function getSshTargetStatus(
  sshTargetId: string,
  {
    automationHostTarget,
    sshConnectionStates,
    sshStateByEnvironment
  }: Pick<
    AutomationTargetAvailabilityArgs,
    'automationHostTarget' | 'sshConnectionStates' | 'sshStateByEnvironment'
  >
): SshConnectionState['status'] {
  if (automationHostTarget?.kind !== 'environment') {
    return sshConnectionStates.get(sshTargetId)?.status ?? 'disconnected'
  }
  const bucket = sshStateByEnvironment?.get(automationHostTarget.environmentId)
  return (
    (bucket?.targetsHydrated ? bucket.connectionStates.get(sshTargetId)?.status : null) ??
    'disconnected'
  )
}

function getSshHostAvailability(
  status: SshConnectionState['status'],
  t: Translate
): AutomationTargetAvailability {
  switch (status) {
    case 'connected':
      return { canRunNow: true, reason: 'available', message: null }
    case 'auth-failed':
    case 'reconnection-failed':
      return unavailable(
        'ssh-auth-needed',
        t(
          'auto.components.automations.automationTargetAvailability.connectSshHost',
          'Connect this SSH host before running manually.'
        )
      )
    case 'connecting':
    case 'deploying-relay':
    case 'reconnecting':
      return unavailable(
        'ssh-connecting',
        t(
          'auto.components.automations.automationTargetAvailability.sshHostConnecting',
          'This SSH host is still connecting.'
        )
      )
    case 'disconnected':
    case 'error':
      return unavailable(
        'ssh-unavailable',
        t(
          'auto.components.automations.automationTargetAvailability.connectSshHost',
          'Connect this SSH host before running manually.'
        )
      )
  }
}

function getRuntimeAutomationAvailability(
  environmentId: string,
  runtimeStatusByEnvironmentId: ReadonlyMap<string, RuntimeEnvironmentStatus> | undefined,
  t: Translate = translate
): AutomationTargetAvailability {
  const entry = runtimeStatusByEnvironmentId?.get(environmentId)
  if (!entry) {
    return unavailable(
      'runtime-checking',
      t(
        'auto.components.automations.automationTargetAvailability.checkingRemoteServer',
        'Checking the selected remote server before running manually.'
      )
    )
  }
  if (!entry.status) {
    return unavailable(
      'runtime-unavailable',
      t(
        'auto.components.automations.automationTargetAvailability.reconnectRemoteServer',
        'Reconnect this remote server before running manually.'
      )
    )
  }
  if (entry.status.graphStatus !== 'ready') {
    return unavailable(
      'runtime-unavailable',
      t(
        'auto.components.automations.automationTargetAvailability.remoteServerNotReady',
        'The selected remote server is not ready to run automations yet.'
      )
    )
  }
  const compat = evaluateRuntimeStatusCompat(entry.status)
  if (compat.kind === 'blocked') {
    return unavailable(
      'runtime-update-required',
      describeRuntimeCompatBlock(compat, t, runtimeServerLabel(environmentId))
    )
  }
  return { canRunNow: true, reason: 'available', message: null }
}

function getAutomationSshTargetId(automation: Automation, repo: Repo): string | null {
  const parsedHost = parseExecutionHostId(automation.runContext?.hostId)
  if (parsedHost?.kind === 'ssh') {
    return parsedHost.targetId
  }
  if (automation.executionTargetType === 'ssh' && automation.executionTargetId.trim()) {
    return automation.executionTargetId
  }
  return repo.connectionId?.trim() || null
}

function hostMismatch(t: Translate): AutomationTargetAvailability {
  return unavailable(
    'host-mismatch',
    t(
      'auto.components.automations.automationTargetAvailability.hostMismatch',
      'The saved run host no longer matches this project setup.'
    )
  )
}

function unavailable(
  reason: Exclude<AutomationTargetAvailability['reason'], 'available'>,
  message: string
): AutomationTargetAvailability {
  return { canRunNow: false, reason, message }
}
