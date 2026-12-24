import { useCallback, useEffect, useState } from 'react'
import { sameExecutionHostId } from '@/lib/workspace/creation/project-host-workspace-target-legacy'
import { getRuntimeRepoBaseRefDefault } from '@/runtime/source-control/references/runtime-repo-client'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { DEFAULT_BASE_REF_PROBES } from '../../../../../shared/git/refs/git-default-base-ref'
import { gitRefTargetsBranchName } from '../../../../../shared/git/remotes/git-remote-branch-name'
import type { ComposerModel } from '../composer-model'

/** Set while the base is still the parent's branch as prefilled; any pick drops it. */
export type ParentBranchPrefill = 'undecided' | 'kept'

type ComposerBase = { branch: string | undefined; parentPrefill?: ParentBranchPrefill }

type ParentProject = {
  hostId: ExecutionHostId
  repoId: string
  pinnedBase: string | undefined
}

/** A local default branch can lag its remote, so a parent on it keeps the project default. */
function decideParentBranchBase(parentBranch: string, projectDefault: string | null): ComposerBase {
  return gitRefTargetsBranchName(projectDefault, parentBranch.replace(/^refs\/heads\//, ''))
    ? { branch: undefined }
    : { branch: parentBranch, parentPrefill: 'kept' }
}

/** Rejects when the project default is unknown, so a possibly stale default is never sent. */
export async function resolveParentBranchBase(
  parentBranch: string,
  { hostId, repoId, pinnedBase }: ParentProject,
  options: { wakeWslDistro?: boolean } = {}
): Promise<ComposerBase> {
  if (pinnedBase) {
    return decideParentBranchBase(parentBranch, pinnedBase)
  }
  const { defaultBaseRef, refusedWslDistro } = await getRuntimeRepoBaseRefDefault(
    hostId,
    repoId,
    options
  )
  // Hosts report a failed Git read as null, but an existing probed branch always yields a default.
  const readFailed =
    !defaultBaseRef && DEFAULT_BASE_REF_PROBES.some(({ ref }) => ref === parentBranch)
  if (refusedWslDistro || readFailed) {
    throw new Error('Could not look up the default base branch for the parent worktree.')
  }
  return decideParentBranchBase(parentBranch, defaultBaseRef)
}

type ComposerBaseBranchInput = Pick<
  ComposerModel,
  | 'initialBaseBranch'
  | 'initialBaseBranchStartPoint'
  | 'initialRepoId'
  | 'initialWorkspaceTarget'
  | 'newWorkspaceDraft'
  | 'persistDraft'
  | 'selectedEphemeralVmRecipeId'
  | 'selectedRepo'
>

export function useComposerBaseBranch({
  initialBaseBranch,
  initialBaseBranchStartPoint,
  initialRepoId,
  initialWorkspaceTarget,
  newWorkspaceDraft,
  persistDraft,
  selectedEphemeralVmRecipeId,
  selectedRepo
}: ComposerBaseBranchInput) {
  const repoId = selectedRepo?.id
  const hostId = selectedRepo ? getRepoExecutionHostId(selectedRepo) : undefined
  const pinnedBase = selectedRepo?.worktreeBaseRef
  // Repo ids can repeat across hosts, and another host or VM checkout may lack the parent's branch.
  const onParentProject =
    !selectedEphemeralVmRecipeId &&
    hostId !== undefined &&
    repoId === initialRepoId &&
    (!initialWorkspaceTarget || sameExecutionHostId(hostId, initialWorkspaceTarget.hostId))

  const [base, setBase] = useState<ComposerBase>(() => {
    if (persistDraft) {
      return { branch: newWorkspaceDraft?.baseBranch }
    }
    if (!initialBaseBranch || initialBaseBranchStartPoint !== 'parent-branch') {
      return { branch: initialBaseBranch }
    }
    return onParentProject && pinnedBase
      ? decideParentBranchBase(initialBaseBranch, pinnedBase)
      : { branch: initialBaseBranch, parentPrefill: 'undecided' }
  })
  const setBaseBranch = useCallback((branch: string | undefined): void => setBase({ branch }), [])

  const { branch: baseBranch, parentPrefill: parentBranchPrefill } =
    base.parentPrefill && !onParentProject ? { branch: undefined } : base
  const undecidedParentBranch = parentBranchPrefill === 'undecided' ? baseBranch : undefined

  useEffect(() => {
    if (!undecidedParentBranch || !repoId || !hostId) {
      return
    }
    let stale = false
    void resolveParentBranchBase(undecidedParentBranch, { hostId, repoId, pinnedBase })
      .then((decided) => {
        if (!stale) {
          setBase((current) => (current.parentPrefill === 'undecided' ? decided : current))
        }
      })
      // Stays undecided; Create asks again.
      .catch(() => {})
    return () => {
      stale = true
    }
  }, [undecidedParentBranch, pinnedBase, hostId, repoId])

  return { baseBranch, setBaseBranch, parentBranchPrefill }
}
