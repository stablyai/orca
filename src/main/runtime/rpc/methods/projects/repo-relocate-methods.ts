import { defineMethod, notShared } from '../../core'
import { RepoRelocate } from '../../../../../shared/rpc-contract/projects/repo-params'
import { projectRepoVisibilityForClient } from '../../workspace-client-views/repo-visibility-projection'

export const REPO_RELOCATE_METHODS = [
  defineMethod({
    name: 'repo.relocate',
    ...notShared('workspace'),
    params: RepoRelocate,
    handler: async (params, context) => ({
      repo: projectRepoVisibilityForClient(
        await context.runtime.relocateRepo(
          params.repo,
          params.path,
          params.force === true ? { force: true } : undefined
        ),
        context
      )
    })
  })
]
