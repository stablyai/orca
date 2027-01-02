import { toast } from 'sonner'
import { appStoreActions } from '@/store/actions'
import type { NestedRepoScanResult } from '#shared/project/groups/project-group-types'
import type { Repo } from '#shared/repository/repo-types'
import type { CapturedRuntimeOwner } from '../host-selection/add-repo-runtime-owner'
import { trackNestedFolderOpen } from './track-nested-folder-open'
import {
  openFolderConfirmation,
  type FolderHandoff
} from '../host-selection/use-add-repo-hosted-controller'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { errorMessage } from '#shared/errors/error-message'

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
  /** User-entered project name; falls back to the host's basename naming when absent. */
  displayName?: string
  projectGroupId?: string
  folderHandoff?: FolderHandoff
  closeModal: () => void
  /** Settles the add that opened this review; must run before close resets it with null. */
  reportProject: (added: Repo) => void
  setIsAdding: (value: boolean) => void
}): Promise<void> {
  trackNestedFolderOpen(args)
  args.setIsAdding(true)
  try {
    if (args.connectionId) {
      args.closeModal()
      openFolderConfirmation(args.folderHandoff, {
        folderPath: args.scan.selectedPath,
        connectionId: args.connectionId,
        runtimeEnvironmentId: args.owner,
        projectGroupId: args.projectGroupId,
        ...(args.displayName ? { displayName: args.displayName } : {})
      })
      return
    }
    const repo = await appStoreActions.addNonGitFolder(args.scan.selectedPath, {
      runtimeEnvironmentId: args.owner ?? null,
      activateFolder: !args.folderHandoff,
      projectGroupId: args.projectGroupId,
      ...(args.displayName ? { displayName: args.displayName } : {})
    })
    if (args.generation !== args.currentGeneration()) {
      return
    }
    if (repo) {
      args.reportProject(repo)
      args.closeModal()
      await args.folderHandoff?.onProjectAdded(repo.id, getRepoExecutionHostId(repo))
    }
  } catch (err) {
    if (args.generation === args.currentGeneration()) {
      toast.error(errorMessage(err))
    }
  } finally {
    if (args.generation === args.currentGeneration()) {
      args.setIsAdding(false)
    }
  }
}
