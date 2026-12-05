import { toast } from 'sonner'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { getRepoMainWorktreeId } from '../../../../shared/worktree/id'
import { suggestionPathBasename } from '../../../../shared/worktree/naming/worktree-name-suggestion'
import { translate } from '@/i18n/i18n'
import { joinPath } from '@/lib/path'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import {
  fetchRuntimeGit,
  getRuntimeGitUpstreamStatus
} from '@/runtime/source-control/git/runtime-git-sync-client'
import { getRuntimeGitStatus } from '@/runtime/source-control/git/runtime-git-status-client'
import { useAppStore } from '@/store'
import { repoMatchesHostIdentity } from '@/store/repos/repo-host-identity'
import { ERROR_TOAST_DURATION } from '@/store/repos/repo-state'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { checkCloneTargetOn } from '../sidebar/project-admission/clone-folder/use-clone-folder-override'
import { getRuntimeDefaultCreateProjectParent } from '../sidebar/project-admission/create/runtime-create-project-parent'
import { resolveDeleteTargetGitContext } from '../sidebar/workspace-actions/deletion/use-delete-worktree-status-hydration'
import { branchDisplayName } from '../sidebar/workspace-card/identity/worktree-branch-display'
import { getSuggestedCreatureName } from '../sidebar/workspace-creation/naming/worktree-name-suggestions'
import { resolveHostRemoteBranch, type WorkspaceOnHostPlan } from './open-on-host-branch-plan'
import { getSourceHostLabel, type OpenOnHostTarget } from './open-on-host-targets'

export type OpenOnHostLocation =
  /** repoId null: the checkout is on the host but the server has no setup for it yet. */
  | { kind: 'existing'; repoId: string | null; path: string }
  | { kind: 'clone'; url: string; destination: string; folderName: string }
  | { kind: 'unavailable'; reason: string }

export async function resolveOpenOnHostLocation(
  target: OpenOnHostTarget,
  cloneUrl: string
): Promise<OpenOnHostLocation> {
  if (target.existingSetup) {
    return {
      kind: 'existing',
      repoId: target.existingSetup.repoId,
      path: target.existingSetup.path
    }
  }
  if (target.unregisteredPath) {
    return { kind: 'existing', repoId: null, path: target.unregisteredPath }
  }
  const destination = await getRuntimeDefaultCreateProjectParent(target.environmentId, 15_000)
  const check = await checkCloneTargetOn(
    { kind: 'environment', environmentId: target.environmentId },
    { url: cloneUrl, destination }
  )
  if (!check || check.status === 'free') {
    // Why: '' (older host, no check) lets the host derive the folder from the URL.
    return { kind: 'clone', url: cloneUrl, destination, folderName: check?.folderName ?? '' }
  }
  if (check.suggestedFolderName) {
    return { kind: 'clone', url: cloneUrl, destination, folderName: check.suggestedFolderName }
  }
  return {
    kind: 'unavailable',
    reason: translate(
      'openOnHost.cloneFolderTaken',
      "{{path}} is already used on {{host}}. Set this project's location on {{host}} in Project Settings",
      { path: joinPath(destination, check.folderName), host: target.label }
    )
  }
}

export type OpenOnHostRequest = {
  projectId: string
  displayName: string
  target: OpenOnHostTarget
  location: Exclude<OpenOnHostLocation, { kind: 'unavailable' }>
  /** Absent for a project open. */
  workspace?: { worktree: Worktree; plan: Extract<WorkspaceOnHostPlan, { kind: 'ready' }> }
}

type OpenOnHostResult = { worktreeId: string; notice: string | null }

/** Null after a failure it has already toasted (a workspace refusal creates nothing on the host); 'failed-after-clone' when a retry must not clone again. */
export async function runOpenOnHost(
  request: OpenOnHostRequest
): Promise<OpenOnHostResult | 'failed-after-clone' | null> {
  const { projectId, displayName, target, location, workspace } = request
  const state = useAppStore.getState()
  const existingRepoId = location.kind === 'existing' ? location.repoId : null
  const loadedRepo =
    existingRepoId !== null
      ? state.repos.find((repo) => repoMatchesHostIdentity(repo, existingRepoId, target.hostId))
      : undefined
  if (existingRepoId !== null && !loadedRepo) {
    toast.error(
      translate(
        'openOnHost.hostCopyNotLoaded',
        "{{host}}'s copy of this project isn't loaded yet",
        {
          host: target.label
        }
      ),
      { duration: ERROR_TOAST_DURATION }
    )
    return null
  }
  // Why: a refused push or branch check must not leave a new clone on the host, so the source side runs first.
  const prepared = workspace ? await prepareSourceBranch(workspace, target) : null
  if (workspace && !prepared) {
    return null
  }
  const remoteBranch = prepared?.remoteBranch ?? null
  // setupProjectExistingFolder and setupProjectClone toast their own failures.
  const hostRepo: Repo | null | undefined =
    loadedRepo ??
    (location.kind === 'existing'
      ? (
          await state.setupProjectExistingFolder({
            projectId,
            hostId: target.hostId,
            path: location.path,
            displayName
          })
        )?.repo
      : (
          await state.setupProjectClone({
            projectId,
            hostId: target.hostId,
            url: location.url,
            destination: location.destination,
            ...(location.folderName ? { folderName: location.folderName } : {}),
            displayName
          })
        )?.repo)
  if (!hostRepo) {
    return null
  }
  const failed = location.kind === 'clone' ? 'failed-after-clone' : null
  try {
    await fetchHostRemote(hostRepo, target, remoteBranch)
    // Project open: no base branch, so the host uses its default base (normally origin/<default>).
    const result = await useAppStore
      .getState()
      .createWorktree(
        hostRepo.id,
        workspace
          ? suggestionPathBasename(workspace.worktree.path)
          : getSuggestedCreatureName(selectWorktreesByRepo(useAppStore.getState())),
        remoteBranch ? `${remoteBranch.remoteName}/${remoteBranch.branchName}` : undefined,
        'inherit',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        remoteBranch?.branchName,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        remoteBranch
          ? { executionHostId: target.hostId, branchIntent: 'open-existing-v2' }
          : { executionHostId: target.hostId, nameWasGenerated: true }
      )
    activateAndRevealWorktree(result.worktree.id, { executionHostId: target.hostId })
    return {
      worktreeId: result.worktree.id,
      notice: getNotice(request, prepared, result.worktree.head)
    }
  } catch (error) {
    toast.error(error instanceof Error ? error.message : String(error), {
      duration: ERROR_TOAST_DURATION
    })
    return failed
  }
}

type RemoteBranch = { remoteName: string; branchName: string }
/** sourceHead and localOnlyCommits are read live at Open, not from the dialog's snapshot. */
type PreparedSource = { remoteBranch: RemoteBranch; sourceHead: string; localOnlyCommits: number }

/** Pushes and resolves the source branch; null after a failure it has already toasted. */
async function prepareSourceBranch(
  { worktree, plan }: NonNullable<OpenOnHostRequest['workspace']>,
  target: OpenOnHostTarget
): Promise<PreparedSource | null> {
  try {
    const ctx = resolveDeleteTargetGitContext(worktree, useAppStore.getState().repos)
    if (!ctx) {
      throw new Error(
        translate('openOnHost.sourceUnavailable', "Can't reach the host of this workspace")
      )
    }
    // Why: the push target and the notices read the live checkout, so a switched branch or new commit counts.
    const live = await getRuntimeGitStatus(ctx, { includeLineStats: false })
    if (branchDisplayName(live.branch ?? '') !== branchDisplayName(worktree.branch)) {
      throw new Error(
        translate(
          'openOnHost.branchChanged',
          'This workspace is no longer on {{branch}}. Reopen this dialog',
          { branch: branchDisplayName(worktree.branch) }
        )
      )
    }
    const sourceHead = live.head ?? worktree.head
    if (plan.sync !== 'none') {
      try {
        await useAppStore
          .getState()
          .pushBranch(
            worktree.id,
            worktree.path,
            plan.sync === 'publish',
            ctx.connectionId,
            worktree.pushTarget,
            { runtimeTarget: ctx.target }
          )
      } catch {
        // Why: pushBranch already toasted git's reason (e.g. a rejected diverged push); never open a stale tip.
        return null
      }
    }
    const liveUpstream = await getRuntimeGitUpstreamStatus(ctx, worktree.pushTarget)
    const remoteBranch = resolveHostRemoteBranch(
      liveUpstream,
      branchDisplayName(worktree.branch),
      worktree.pushTarget
    )
    if (!remoteBranch) {
      throw new Error(
        translate(
          'openOnHost.noRemoteBranch',
          'This branch has no remote branch {{host}} can open',
          {
            host: target.label
          }
        )
      )
    }
    return { remoteBranch, sourceHead, localOnlyCommits: liveUpstream.ahead }
  } catch (error) {
    toast.error(error instanceof Error ? error.message : String(error), {
      duration: ERROR_TOAST_DURATION
    })
    return null
  }
}

async function fetchHostRemote(
  hostRepo: Repo,
  target: OpenOnHostTarget,
  remoteBranch: RemoteBranch | null
): Promise<void> {
  try {
    await fetchRuntimeGit(
      {
        target: { kind: 'environment', environmentId: target.environmentId },
        worktreeId: getRepoMainWorktreeId(hostRepo),
        worktreePath: hostRepo.path
      },
      remoteBranch ?? undefined
    )
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (/does not appear to be a git repository|No such remote/i.test(message)) {
      throw new Error(
        translate('openOnHost.missingRemote', "{{host}}'s clone has no remote {{remote}}", {
          host: target.label,
          remote: remoteBranch?.remoteName ?? 'origin'
        })
      )
    }
    throw error
  }
}

function getNotice(
  { target, workspace }: OpenOnHostRequest,
  prepared: PreparedSource | null,
  hostHead: string
): string | null {
  if (!workspace || !prepared) {
    return null
  }
  const { worktree, plan } = workspace
  if (prepared.localOnlyCommits > 0) {
    return translate(
      'openOnHost.localCommitsStay',
      'Your {{count}} local commits stay on {{source}}',
      {
        count: prepared.localOnlyCommits,
        source: getSourceHostLabel(worktree.hostId),
        defaultValue_one: 'Your {{count}} local commit stays on {{source}}'
      }
    )
  }
  if (plan.expectSameHead && hostHead !== prepared.sourceHead) {
    return translate(
      'openOnHost.headMismatch',
      "{{host}}'s copy of {{branch}} is at a different commit than {{source}}",
      {
        host: target.label,
        branch: branchDisplayName(worktree.branch),
        source: getSourceHostLabel(worktree.hostId)
      }
    )
  }
  return null
}
