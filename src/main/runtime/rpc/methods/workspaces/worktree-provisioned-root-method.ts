import { getLocalWorktreeCatalogVersion } from '../../../../workspaces/catalog/local-worktree-scan-generation'
import { WorktreeAdoptProvisionedRoot } from '../../../../../shared/rpc-contract/workspaces/worktree-provisioned-root-params'
import { buildCliWorkspaceProvenance } from '../../../../../shared/worktree/creation/cli-workspace-provenance'
import { defineMethod } from '../../core'

export const WORKTREE_PROVISIONED_ROOT_METHOD = defineMethod({
  name: 'worktree.adoptProvisionedRoot',
  permission: 'workspace',
  share: 'not-shared',
  params: WorktreeAdoptProvisionedRoot,
  handler: async (params, { runtime }) => {
    const {
      repo,
      linkedIssue,
      linkedPR,
      linkedGitLabMR,
      linkedGitLabIssue,
      cliProvenanceRequest,
      ...request
    } = params
    // Why: null clears a link on update; a fresh adoption has nothing to clear.
    const result = await runtime.adoptManagedProvisionedRoot(repo, {
      ...request,
      cliProvenance: buildCliWorkspaceProvenance(cliProvenanceRequest, {
        startupAgent: request.createdWithAgent,
        createdAt: Date.now()
      }),
      linkedIssue: linkedIssue ?? undefined,
      linkedPR: linkedPR ?? undefined,
      linkedGitLabMR: linkedGitLabMR ?? undefined,
      linkedGitLabIssue: linkedGitLabIssue ?? undefined
    })
    return { ...result, catalogVersion: getLocalWorktreeCatalogVersion(result.worktree.repoId) }
  }
})
