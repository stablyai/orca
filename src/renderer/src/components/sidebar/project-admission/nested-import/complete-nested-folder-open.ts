import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import type { WorktreeFetchOptions } from '@/store/slices/worktrees/listing/worktree-fetch-options'
import type { NestedRepoScanResult } from '../../../../../../shared/project/groups/project-group-types'
import { isGitRepoKind } from '../../../../../../shared/repository/repo-kind'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { AddRepoExistingWorkspaceSource } from '../../../../../../shared/telemetry/schemas/telemetry-property-schemas'
import type { CompleteGitRepoAdd } from '../completion/use-complete-git-repo-add'
import {
  worktreeRefreshOptions,
  type CapturedRuntimeOwner
} from '../host-selection/add-repo-runtime-owner'
import { defaultProjectGroupNameForPath } from '../dialog/add-repo-dialog-types'
import { reportAfterGitRepoReady } from './report-after-git-repo-ready'
import { trackNestedFolderOpen } from './track-nested-folder-open'
import type { NestedProjectReporter } from './useAddRepoNestedReviewState'

export function resolveNestedFolderDisplayName(
  enteredGroupName: string,
  selectedPath: string
): string | undefined {
  // Only edited names override host defaults, such as an SSH label for its home directory.
  const enteredName = enteredGroupName.trim()
  return enteredName && enteredName !== defaultProjectGroupNameForPath(selectedPath)
    ? enteredName
    : undefined
}

export function resolveNestedGitRepoAddSource(
  connectionId: string | null,
  activeRuntimeEnvironmentId?: string | null
): AddRepoExistingWorkspaceSource {
  if (connectionId) {
    return 'ssh_remote_path'
  }
  return activeRuntimeEnvironmentId?.trim() ? 'runtime_server_path' : 'local_folder_picker'
}

export async function completeNestedFolderOpen(args: {
  scan: NestedRepoScanResult
  generation: number
  currentGeneration: () => number
  attemptId: string | null
  runtimeKind: Parameters<typeof trackNestedFolderOpen>[0]['runtimeKind']
  connectionId: string | null
  selectedCount: number
  getRuntimeKind: Parameters<typeof trackNestedFolderOpen>[0]['getRuntimeKind']
  owner: CapturedRuntimeOwner
  activeRuntimeEnvironmentId?: string | null
  /** User-entered project name; falls back to the host's basename naming when absent. */
  displayName?: string
  closeModal: () => void
  fetchWorktrees: (repoId: string, options?: WorktreeFetchOptions) => Promise<unknown>
  onGitRepoReady: CompleteGitRepoAdd
  takeProjectReporter: () => NestedProjectReporter | null
  /** Settles the add that opened this review; must run before close resets it with null. */
  reportProject?: (added: Repo) => void
  setIsAdding: (value: boolean) => void
}): Promise<void> {
  const reportProject =
    args.reportProject ?? ((added: Repo) => args.takeProjectReporter()?.({ repo: added }))
  trackNestedFolderOpen(args)
  args.setIsAdding(true)
  try {
    const state = useAppStore.getState()
    if (args.scan.selectedPathKind === 'git_repo') {
      if (args.generation !== args.currentGeneration()) {
        return
      }
      const repo = await state.addRepoPath(args.scan.selectedPath, 'git', {
        runtimeEnvironmentId: args.owner ?? null,
        ...(args.displayName ? { displayName: args.displayName } : {})
      })
      if (args.generation !== args.currentGeneration()) {
        return
      }
      if (repo && isGitRepoKind(repo)) {
        const ownerOptions = worktreeRefreshOptions(args.owner ?? null, args.connectionId)
        await args.fetchWorktrees(repo.id, ownerOptions)
        if (args.generation !== args.currentGeneration()) {
          return
        }
        const source = resolveNestedGitRepoAddSource(
          args.connectionId,
          args.activeRuntimeEnvironmentId
        )
        await reportAfterGitRepoReady(
          args.takeProjectReporter(),
          () => args.onGitRepoReady(repo.id, source, ownerOptions.executionHostId),
          { repo }
        )
        return
      }
      if (repo) {
        reportProject(repo)
        args.closeModal()
      }
      return
    }
    if (args.connectionId) {
      args.closeModal()
      state.openModal('confirm-non-git-folder', {
        folderPath: args.scan.selectedPath,
        connectionId: args.connectionId,
        runtimeEnvironmentId: args.owner,
        ...(args.displayName ? { displayName: args.displayName } : {})
      })
      return
    }
    const repo = await state.addNonGitFolder(args.scan.selectedPath, {
      runtimeEnvironmentId: args.owner ?? null,
      ...(args.displayName ? { displayName: args.displayName } : {})
    })
    if (args.generation !== args.currentGeneration()) {
      return
    }
    if (repo) {
      reportProject(repo)
      args.closeModal()
    }
  } catch (err) {
    if (args.generation === args.currentGeneration()) {
      toast.error(err instanceof Error ? err.message : String(err))
    }
  } finally {
    if (args.generation === args.currentGeneration()) {
      args.setIsAdding(false)
    }
  }
}
