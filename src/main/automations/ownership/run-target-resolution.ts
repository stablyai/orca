import { findAutomationRepo } from '../../../shared/automations/ownership/automation-repo-target'
import { findProjectHostSetup } from '../../../shared/project/host-setup/project-host-setup-target'
import type { Store } from '../../persistence/loading-store/store'
import type { Automation } from '../../../shared/automations/automation-definition'
import { getAutomationLegacyRepoId } from '../../../shared/automations/history/automation-run-identity'
import {
  AUTOMATION_ORPHAN_ISSUES,
  type AutomationCapturedHostIssue
} from '../../../shared/automations/ownership/automation-list-scope'
import { AUTOMATION_CAPTURED_HOST_REFUSALS } from '../../../shared/automations/ownership/automation-owner-conflict'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toSshExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { resolveFolderWorkspaceHost } from '../../../shared/folder-workspaces/folder-workspace-execution-host'
import type { ProjectHostSetup } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import { folderIdOfSelector } from '../../../shared/workspace/identity/workspace-scope'
import { splitWorktreeIdForFilesystem } from '../../../shared/worktree/id'
import {
  buildWorkspaceRunContext,
  type WorkspaceRunContext
} from '../../../shared/work-items/task-source-context'
import {
  automationRunFailure,
  type AutomationRunFailure
} from '../../../shared/automations/history/automation-run-failure-copy'
import { AutomationDispatchCancelledError } from '../dispatch/automation-dispatch-cancelled-error'
import {
  isOrcadFencedAutomation,
  managedOrcadHostOf,
  ORCAD_FENCED_AUTOMATION
} from './orcad-fenced-automation'
import { resolveBotAutomationRunTarget, type AutomationBotRunTarget } from '../bot-run-target'

export type AutomationRepoRunTarget = {
  ok: true
  cwd: string
  repo: Repo
  setup?: ProjectHostSetup
}

export type AutomationRunTargetResult =
  | AutomationRepoRunTarget
  | AutomationBotRunTarget
  | ({ ok: false } & AutomationRunFailure)

// Keep diagnoses distinct and stable: skip coalescing keys on exact error text.
const CAPTURED_HOST_REFUSALS: Record<AutomationCapturedHostIssue, () => AutomationRunFailure> = {
  [AUTOMATION_ORPHAN_ISSUES.hostReselection]: () => ({
    error: AUTOMATION_CAPTURED_HOST_REFUSALS[AUTOMATION_ORPHAN_ISSUES.hostReselection]
  }),
  [AUTOMATION_ORPHAN_ISSUES.malformed]: () => ({
    error: AUTOMATION_CAPTURED_HOST_REFUSALS[AUTOMATION_ORPHAN_ISSUES.malformed]
  }),
  [AUTOMATION_ORPHAN_ISSUES.targetMissing]: () => automationRunFailure('targetMissing'),
  [AUTOMATION_ORPHAN_ISSUES.targetReplaced]: () => automationRunFailure('targetReplaced'),
  [AUTOMATION_ORPHAN_ISSUES.workspaceHostAmbiguous]: () =>
    automationRunFailure('workspaceHostAmbiguous'),
  [AUTOMATION_ORPHAN_ISSUES.workspaceOnPairedServer]: () =>
    automationRunFailure('targetUnavailable')
}

type AutomationRunTargetOptions = {
  allowRemoteHostScheduling?: boolean
}

function automationWorkingDirectory(
  store: Store,
  automation: Automation,
  repo: Repo
): string | null {
  if (automation.workspaceMode !== 'existing') {
    return repo.path
  }
  const workspaceId = automation.workspaceId ?? ''
  const folderId = folderIdOfSelector(workspaceId)
  if (folderId === undefined) {
    return splitWorktreeIdForFilesystem(workspaceId)?.worktreePath || null
  }
  const folderWorkspaces = store.getFolderWorkspaces()
  const folder = folderWorkspaces.find((entry) => entry.id === folderId)
  if (!folder) {
    return null
  }
  const host = resolveFolderWorkspaceHost(
    { folderWorkspaces, projectGroups: store.getProjectGroups(), repos: store.getRepos() },
    folderId
  )
  const folderHostId =
    host.kind === 'ssh' ? toSshExecutionHostId(host.targetId) : LOCAL_EXECUTION_HOST_ID
  if (folderHostId === getRepoExecutionHostId(repo)) {
    return folder.folderPath
  }
  // Prechecks run on the project's host, where another host's folder path does not exist. A command
  // is the whole run, so it never falls back to a directory that was not selected.
  return automation.command ? null : repo.path
}

function resolveAutomationOwnerRefusal(
  store: Store,
  automation: Automation
): AutomationRunFailure | null {
  if (store.automationOwnerPrecondition(automation.id)?.selector.kind !== 'orphan') {
    return null
  }
  const issue = store.parts.automations.automationCapturedHostIssue(automation)
  return issue ? CAPTURED_HOST_REFUSALS[issue]() : automationRunFailure('noRunnableHost')
}

function resolveLegacyAutomationRunTarget(
  store: Store,
  automation: Automation
): AutomationRepoRunTarget | { ok: false; error: string } {
  const repoId = getAutomationLegacyRepoId(automation)
  const rows = store.getRepos().filter((entry) => entry.id === repoId)
  // Reject twin repos before getRepo or owner resolution silently selects one host.
  if (rows.length > 1) {
    return { ok: false, ...automationRunFailure('legacyTwinHosts') }
  }
  const ownerRefusal = resolveAutomationOwnerRefusal(store, automation)
  if (ownerRefusal) {
    return { ok: false, ...ownerRefusal }
  }
  const repo = rows[0]
  const cwd = repo && automationWorkingDirectory(store, automation, repo)
  if (!repo || !cwd) {
    return { ok: false, ...automationRunFailure('targetUnavailable') }
  }
  return { ok: true, cwd, repo }
}

/** Capture a legacy host only if the folder and destination stay unchanged. */
function findLegacyAutomationRunContextStamp(
  store: Store,
  automation: Automation,
  options: AutomationRunTargetOptions
): WorkspaceRunContext | null {
  if (automation.runContext || automation.bot) {
    return null
  }
  const legacy = resolveLegacyAutomationRunTarget(store, automation)
  if (!legacy.ok) {
    return null
  }
  const repoHostId = getRepoExecutionHostId(legacy.repo)
  const setup = store
    .getProjectHostSetups()
    .find((candidate) => candidate.repoId === legacy.repo.id && candidate.hostId === repoHostId)
  const runContext = setup
    ? buildWorkspaceRunContext({
        projectId: setup.projectId,
        hostId: setup.hostId,
        projectHostSetupId: setup.id,
        repoId: legacy.repo.id,
        path: setup.path
      })
    : null
  if (!runContext) {
    return null
  }
  const captured = resolveAutomationRunTarget(store, { ...automation, runContext }, options)
  return captured.ok &&
    'repo' in captured &&
    captured.cwd === legacy.cwd &&
    getRepoExecutionHostId(captured.repo) === repoHostId
    ? runContext
    : null
}

/** Capture before the dispatch snapshot so later checks use the persisted target. */
export function captureLegacyRunTarget(
  store: Store,
  automation: Automation,
  allowRemoteHostScheduling: boolean
): Automation {
  // The scheduler's first write; a fenced row must stay as the move exported it.
  if (isOrcadFencedAutomation(store, automation)) {
    throw new AutomationDispatchCancelledError(ORCAD_FENCED_AUTOMATION)
  }
  const runContext = findLegacyAutomationRunContextStamp(store, automation, {
    allowRemoteHostScheduling
  })
  if (!runContext) {
    return automation
  }
  // Another run may have captured first, even if this write was refused.
  store.parts.automations.stampLegacyAutomationRunContext(automation.id, runContext)
  return store.listAutomations().find((entry) => entry.id === automation.id) ?? automation
}

export function resolveAutomationRunTarget(
  store: Store,
  automation: Automation,
  options: AutomationRunTargetOptions = {}
): AutomationRunTargetResult {
  if (automation.bot) {
    return resolveBotAutomationRunTarget(store, automation.bot)
  }
  const managedHost = managedOrcadHostOf(store, automation)
  if (managedHost) {
    return { ok: false, ...automationRunFailure('managedHostServer', { host: managedHost.label }) }
  }
  const context = automation.runContext ?? null
  if (!context) {
    return resolveLegacyAutomationRunTarget(store, automation)
  }
  const parsedHost = parseExecutionHostId(context.hostId)
  if (
    parsedHost?.kind === 'runtime' &&
    (!options.allowRemoteHostScheduling || automation.schedulerOwner !== 'remote_host_service')
  ) {
    return { ok: false, ...automationRunFailure('remoteSchedulingUnavailable') }
  }

  // Use the list’s host-generation verdict: matching IDs and paths can survive host replacement.
  const hostIssue = store.parts.automations.automationCapturedHostIssue(automation)
  if (hostIssue) {
    return { ok: false, ...CAPTURED_HOST_REFUSALS[hostIssue]() }
  }

  const setup = findProjectHostSetup(store.getProjectHostSetups(), {
    setupId: context.projectHostSetupId,
    hostId: context.hostId
  })
  if (!setup) {
    return { ok: false, ...automationRunFailure('projectSetupMissing') }
  }
  if (setup.setupState !== 'ready') {
    return {
      ok: false,
      ...automationRunFailure('projectSetupNotReady', { setupState: setup.setupState })
    }
  }
  // Derived project IDs evolve; compare stable repo, host and path identities instead.
  if (setup.hostId !== context.hostId || setup.repoId !== context.repoId) {
    return { ok: false, ...automationRunFailure('targetSetupMismatch') }
  }

  const repo = findAutomationRepo(store.getRepos(), context.repoId, {
    hostId: context.hostId,
    path: setup.path
  })
  if (!repo) {
    return { ok: false, ...automationRunFailure('repoUnavailable') }
  }
  if (getRepoExecutionHostId(repo) !== context.hostId) {
    return { ok: false, ...automationRunFailure('repoDetached') }
  }
  if (repo.path !== setup.path || context.path !== setup.path) {
    return { ok: false, ...automationRunFailure('projectPathChanged') }
  }

  const cwd = automationWorkingDirectory(store, automation, repo)
  return cwd
    ? { ok: true, cwd, repo, setup }
    : { ok: false, ...automationRunFailure('targetUnavailable') }
}
