import { createNonSecureContextUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import { getRepoHostIdentity } from '../../../../../../shared/repository/repo-host-identity'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  mergeExternalWorktreeInboxPaths,
  subtractExternalWorktreeInboxPaths,
  type ExternalWorktreeImportBase
} from '../../../../../../shared/worktree/visibility/external-worktree-inbox'
import { translate } from '@/i18n/i18n'

export type NewExternalWorktreesInboxActionState = {
  pending: boolean
  error: string | null
}

type RepoExternalWorktreeInboxUpdate = Partial<
  Pick<
    Repo,
    | 'externalWorktreeInboxBaselinePaths'
    | 'importedExternalWorktreePaths'
    | 'externalWorktreeDiscoverySuppressedAt'
  >
> &
  ExternalWorktreeImportBase

type NewExternalWorktreesInboxActionDeps = {
  projectId: string
  repo: Pick<
    Repo,
    | 'connectionId'
    | 'executionHostId'
    | 'externalWorktreeInboxBaselinePaths'
    | 'importedExternalWorktreePaths'
    | 'forgottenWorktreePaths'
  >
  worktreePaths: readonly string[]
  setInboxState: (projectId: string, state: NewExternalWorktreesInboxActionState | null) => void
  updateRepo: (projectId: string, updates: RepoExternalWorktreeInboxUpdate) => Promise<boolean>
  fetchWorktrees: (
    projectId: string,
    options?: { requireAuthoritative?: boolean }
  ) => Promise<boolean>
}

// Keep only the IDs of successful imports whose acknowledgement could not reach the host.
const unconfirmed = new Map<string, Set<string>>()

export async function retryInboxConfirmations(
  scope: string,
  projectId: string,
  updateRepo: NewExternalWorktreesInboxActionDeps['updateRepo']
): Promise<boolean> {
  const ids = unconfirmed.get(scope)
  if (!ids) {
    return true
  }
  for (const id of ids) {
    if (!(await updateRepo(projectId, { externalWorktreeImportId: id }))) {
      return false
    }
    ids.delete(id)
  }
  if (unconfirmed.get(scope) === ids) {
    unconfirmed.delete(scope)
  }
  return true
}

export function inboxConfirmationError(): NewExternalWorktreesInboxActionState {
  return {
    pending: false,
    error: translate(
      'auto.components.sidebar.newExternalWorktreesInboxActions.confirmationFailed',
      'The import succeeded, but confirmation failed. Reopen this dialog to retry.'
    )
  }
}

function newExternalWorktreeInboxKeepHiddenError(): string {
  return translate(
    'auto.components.sidebar.newExternalWorktreesInboxActions.a11c2f6d89',
    'Could not keep external worktrees hidden. Try again.'
  )
}

function newExternalWorktreeInboxImportError(): string {
  return translate(
    'auto.components.sidebar.newExternalWorktreesInboxActions.b7e4d1a062',
    'Could not import external worktrees. Try again.'
  )
}

function newExternalWorktreeInboxSuppressError(): string {
  return translate(
    'auto.components.sidebar.newExternalWorktreesInboxActions.c94f0b3a15',
    'Could not hide external worktrees permanently. Try again.'
  )
}

function rollbackPathList(paths: readonly string[] | undefined): string[] {
  return [...(paths ?? [])]
}

async function refreshAfterRepoInboxUpdate(
  args: NewExternalWorktreesInboxActionDeps,
  updates: RepoExternalWorktreeInboxUpdate & { externalWorktreeImportId: string },
  rollbackUpdates: RepoExternalWorktreeInboxUpdate
): Promise<boolean> {
  const scope = getRepoHostIdentity({ ...args.repo, id: args.projectId })
  args.setInboxState(args.projectId, { pending: true, error: null })
  if (
    unconfirmed.has(scope) &&
    !(await retryInboxConfirmations(scope, args.projectId, args.updateRepo))
  ) {
    args.setInboxState(args.projectId, inboxConfirmationError())
    return false
  }
  const updated = await args.updateRepo(args.projectId, updates)
  if (!updated) {
    args.setInboxState(args.projectId, {
      pending: false,
      error: newExternalWorktreeInboxImportError()
    })
    return false
  }
  const refreshed = await args.fetchWorktrees(args.projectId, { requireAuthoritative: true })
  if (!refreshed) {
    await args.updateRepo(args.projectId, rollbackUpdates)
    args.setInboxState(args.projectId, {
      pending: false,
      error: newExternalWorktreeInboxImportError()
    })
    return false
  }
  // An ID alone retires the pending rollback without writing the repo again.
  const { externalWorktreeImportId } = updates
  if (!(await args.updateRepo(args.projectId, { externalWorktreeImportId }))) {
    const ids = unconfirmed.get(scope) ?? new Set<string>()
    unconfirmed.set(scope, ids.add(externalWorktreeImportId))
    if (!(await retryInboxConfirmations(scope, args.projectId, args.updateRepo))) {
      args.setInboxState(args.projectId, inboxConfirmationError())
      return false
    }
  }
  args.setInboxState(args.projectId, null)
  return true
}

export async function keepNewExternalWorktreeInboxHidden(
  args: NewExternalWorktreesInboxActionDeps
): Promise<void> {
  args.setInboxState(args.projectId, { pending: true, error: null })
  const baseline = mergeExternalWorktreeInboxPaths(
    args.repo.externalWorktreeInboxBaselinePaths,
    args.worktreePaths
  )
  const updated = await args.updateRepo(args.projectId, {
    externalWorktreeInboxBaselinePaths: baseline
  })
  if (!updated) {
    args.setInboxState(args.projectId, {
      pending: false,
      error: newExternalWorktreeInboxKeepHiddenError()
    })
    return
  }
  args.setInboxState(args.projectId, null)
}

export async function importNewExternalWorktreeInboxPaths(
  args: NewExternalWorktreesInboxActionDeps
): Promise<void> {
  const importedExternalWorktreePaths = mergeExternalWorktreeInboxPaths(
    args.repo.importedExternalWorktreePaths,
    args.worktreePaths
  )
  const externalWorktreeInboxBaselinePaths = mergeExternalWorktreeInboxPaths(
    args.repo.externalWorktreeInboxBaselinePaths,
    args.worktreePaths
  )
  const readImportedPaths = rollbackPathList(args.repo.importedExternalWorktreePaths)
  const externalWorktreeImportId = createNonSecureContextUuid()
  // The forgotten paths this import releases; a rollback forgets them again.
  const releasedForgottenPaths = subtractExternalWorktreeInboxPaths(
    args.worktreePaths,
    subtractExternalWorktreeInboxPaths(args.worktreePaths, args.repo.forgottenWorktreePaths ?? [])
  )
  // Each write names the list it started from, so main applies only its change, never a stale copy.
  await refreshAfterRepoInboxUpdate(
    args,
    {
      importedExternalWorktreePaths,
      importedExternalWorktreePathsBase: readImportedPaths,
      externalWorktreeImportId,
      externalWorktreeInboxBaselinePaths
    },
    {
      importedExternalWorktreePaths: readImportedPaths,
      importedExternalWorktreePathsBase: importedExternalWorktreePaths,
      externalWorktreeImportId,
      forgottenWorktreePathsRestore: releasedForgottenPaths,
      externalWorktreeInboxBaselinePaths: rollbackPathList(
        args.repo.externalWorktreeInboxBaselinePaths
      )
    }
  )
}

export async function suppressNewExternalWorktreeInbox(
  args: Omit<NewExternalWorktreesInboxActionDeps, 'fetchWorktrees'>
): Promise<boolean> {
  args.setInboxState(args.projectId, { pending: true, error: null })
  const externalWorktreeInboxBaselinePaths = mergeExternalWorktreeInboxPaths(
    args.repo.externalWorktreeInboxBaselinePaths,
    args.worktreePaths
  )
  const updated = await args.updateRepo(args.projectId, {
    externalWorktreeDiscoverySuppressedAt: Date.now(),
    externalWorktreeInboxBaselinePaths
  })
  if (!updated) {
    args.setInboxState(args.projectId, {
      pending: false,
      error: newExternalWorktreeInboxSuppressError()
    })
    return false
  }
  args.setInboxState(args.projectId, null)
  return true
}
