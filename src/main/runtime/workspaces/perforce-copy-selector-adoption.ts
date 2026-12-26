import { access } from 'node:fs/promises'
import { getRepoSshConnectionId } from '../../../shared/execution-host/execution-host'
import type { WorkspaceCopyListResult } from '../../../shared/perforce/workspace-copy/workspace-copy-types'
import { adoptCopyAtPath, resolveWithCopyAdoption } from '../../perforce/perforce-copy-worktrees'
import type { WorkspaceLookupsPart } from './catalog/workspace-lookups-part'
import type { RuntimePerforceCommandSurface } from '../runtime-perforce-commands'

/**
 * Lets a path: selector name a Perforce copy that Orca has not listed yet: the sidebar syncs a
 * project's copies once per session, so a copy made after that is adopted when first named.
 */
// Why this resolver: agent launches and workspace lookups both reach it, so every caller adopts.
export function installPerforceCopySelectorAdoption(
  catalog: WorkspaceLookupsPart,
  getRepos: () => Parameters<typeof adoptCopyAtPath>[1],
  copies: Pick<RuntimePerforceCommandSurface, 'runPerforceCopyOperationOnRepo'>
): void {
  const resolveGitWorktreeSelector = catalog.resolveGitWorktreeSelector
  const adopting: WorkspaceLookupsPart['resolveGitWorktreeSelector'] = (
    selector,
    requiredHostId,
    reads
  ) =>
    resolveWithCopyAdoption(
      selector,
      () => resolveGitWorktreeSelector(selector, requiredHostId, reads),
      async (path) => {
        const adopted = await adoptCopyAtPath(path, getRepos(), {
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
            (await copies.runPerforceCopyOperationOnRepo(
              repo,
              'syncCopies',
              {}
            )) as WorkspaceCopyListResult
        })
        if (adopted) {
          catalog.invalidateResolvedWorktreeCache()
        }
        return adopted
      }
    )
  Object.assign(catalog, { resolveGitWorktreeSelector: adopting })
}
