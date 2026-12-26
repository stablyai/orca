import { notShared, defineMethod } from '../../core'
import { projectRepoResultVisibilityForClient } from '../../workspace-client-views/repo-visibility-projection'
import {
  RepoCreate,
  RepoEnclosingGitRepo
} from '../../../../../shared/rpc-contract/projects/repo-params'

export const REPO_CREATE_METHODS = [
  defineMethod({
    name: 'repo.create',
    ...notShared('workspace'),
    // Add project from the phone (mobile.project-admission.v1): the host's own create rules.
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: RepoCreate,
    handler: async (params, context) =>
      projectRepoResultVisibilityForClient(
        await context.runtime.createRepo(params.parentPath, params.name, params.kind),
        context
      )
  }),
  // Older hosts answer method_not_found; clients then fall back to <host home>/orca/projects.
  defineMethod({
    name: 'repo.defaultCreateParent',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: null,
    handler: (_params, { runtime }) => ({ parentPath: runtime.getDefaultCreateProjectParent() })
  }),
  // Older hosts answer method_not_found; clients then show no nested-repository note.
  defineMethod({
    name: 'repo.enclosingGitRepo',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: RepoEnclosingGitRepo,
    handler: async (params, { runtime }) => ({
      rootPath: await runtime.findGitRepoRoot(params.parentPath)
    })
  }),
  defineMethod({
    name: 'repo.gitAvailable',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: null,
    handler: async (_params, { runtime }) => ({ available: await runtime.isGitAvailable() })
  })
]
