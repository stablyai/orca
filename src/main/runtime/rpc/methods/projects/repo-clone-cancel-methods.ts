import { defineMethod, notShared } from '../../core'
import { RepositoryCloneCancelled } from '../../../repositories/repository-clone-operations'
import {
  RepoCloneCancel,
  RepoCloneCancellable
} from '../../../../../shared/rpc-contract/projects/repo-params'
import { projectRepoVisibilityForClient } from '../../workspace-client-views/repo-visibility-projection'

export const REPO_CLONE_CANCEL_METHODS = [
  defineMethod({
    name: 'repo.cloneCancellable',
    ...notShared('workspace'),
    // Add project from the phone (mobile.project-admission.v1): the host's own clone rules.
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: RepoCloneCancellable,
    handler: async (params, context) => {
      if (!context.pairedDeviceId) {
        throw new Error('authenticated_device_identity_missing')
      }
      try {
        const repo = await context.runtime.cloneRepoForDevice(
          context.pairedDeviceId,
          params.operationId,
          params.url,
          params.destination,
          params.folderName
        )
        return { repo: projectRepoVisibilityForClient(repo, context) }
      } catch (error) {
        if (error instanceof RepositoryCloneCancelled) {
          return { cancelled: true }
        }
        throw error
      }
    }
  }),
  defineMethod({
    name: 'repo.cloneCancel',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: RepoCloneCancel,
    handler: async (params, context) => {
      if (!context.pairedDeviceId) {
        throw new Error('authenticated_device_identity_missing')
      }
      const outcome = await context.runtime.cancelRepoCloneForDeviceWithOutcome(
        context.pairedDeviceId,
        params.operationId
      )
      return {
        cancelled: outcome === 'cancelled',
        outcome
      }
    }
  })
] as const
