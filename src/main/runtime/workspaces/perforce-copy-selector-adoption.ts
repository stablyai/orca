import { access } from 'node:fs/promises'
import {
  getRepoSshConnectionId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { WorkspaceCopyListResult } from '../../../shared/perforce/workspace-copy/workspace-copy-types'
import { adoptCopyAtPath, resolveWithCopyAdoption } from '../../perforce/perforce-copy-worktrees'
import type { ResolvedWorktree } from './catalog/runtime-worktree-path-identity'
import type { ScopedWorktreeReads } from './catalog/scoped-worktree-row-resolution'
import { RuntimeWorkspaceCatalog } from './catalog/runtime-workspace-catalog'
import type { RuntimePerforceCommandSurface } from '../runtime-perforce-commands'

/**
 * Lets a path: selector name a Perforce copy that Orca has not listed yet: the sidebar syncs a
 * project's copies once per session, so a copy made after that is adopted when first named.
 */
export abstract class RuntimeWorkspaceCatalogWithCopyAdoption extends RuntimeWorkspaceCatalog {
  // Installed by OrcaRuntimeWithPerforceCommands' constructor, a later layer.
  declare runPerforceCopyOperationOnRepo: RuntimePerforceCommandSurface['runPerforceCopyOperationOnRepo']

  // Why this resolver: agent launches and workspace lookups both reach it, so every caller adopts.
  protected override resolveGitWorktreeSelector(
    selector: string,
    requiredHostId?: ExecutionHostId,
    reads?: ScopedWorktreeReads
  ): Promise<ResolvedWorktree> {
    return resolveWithCopyAdoption(
      selector,
      () => super.resolveGitWorktreeSelector(selector, requiredHostId, reads),
      async (path) => {
        const adopted = await adoptCopyAtPath(path, this.store?.getRepos() ?? [], {
          requiredHostId,
          // Why: an SSH project's copy is on that host, so its listing decides instead.
          folderExists: async (path, repo) =>
            Boolean(getRepoSshConnectionId(repo)) ||
            access(path).then(
              () => true,
              () => false
            ),
          syncCopies: async (repo) =>
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: syncCopies answers with the copy listing it adopted from.
            (await this.runPerforceCopyOperationOnRepo(
              repo,
              'syncCopies',
              {}
            )) as WorkspaceCopyListResult
        })
        if (adopted) {
          this.invalidateResolvedWorktreeCache()
        }
        return adopted
      }
    )
  }
}
