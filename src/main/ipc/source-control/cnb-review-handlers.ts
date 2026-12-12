import type { Repo } from '../../../shared/repository/repo-types'
import type { CnbReviewFilesArgs } from '../../../shared/source-control/hosted-review/cnb-review-configuration'
import type { Store } from '../../persistence/loading-store/store'
import { getLocalProjectGhExecOptions } from '../../workspaces/execution-host/project-runtime-git-options'
import { getStoredRepoExecutionHostId } from '../../workspaces/execution-host/repo-execution-host'
import { guardWslUncPathAccess } from '../../wsl/filesystem/wsl-unc-access-gate'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'

export function registerCnbReviewHandlers(
  store: Store,
  ipc: IpcHandleRegistrar,
  resolveRepo: (args: CnbReviewFilesArgs) => Repo,
  resolveWorktreePath: (repo: Repo, worktreePath: string | undefined) => Promise<string>
): void {
  ipc.handle('cnbReview:configuration', async () => {
    const { getCnbReviewConfiguration } = await import('../../cnb/review-configuration')
    return getCnbReviewConfiguration()
  })
  ipc.handle('cnbReview:setToken', async (_event, token: unknown) => {
    const { setCnbReviewToken } = await import('../../cnb/review-configuration')
    setCnbReviewToken(token)
  })
  ipc.handle('cnbReview:scopes', async () => {
    const { getCnbReviewScopes } = await import('../../cnb/review-api')
    return getCnbReviewScopes()
  })
  ipc.handle('cnbReview:files', async (_event, args: CnbReviewFilesArgs) => {
    const repo = resolveRepo(args)
    const localGitOptions = getLocalProjectGhExecOptions(store, repo)
    return guardWslUncPathAccess(
      repo.path,
      async () => {
        const repoPath = await resolveWorktreePath(repo, args.worktreePath)
        const { getCnbReviewFiles } = await import('../../cnb/review-client')
        return getCnbReviewFiles({
          repoPath,
          number: args.number,
          reviewUrl: args.reviewUrl,
          executionHostId: getStoredRepoExecutionHostId(repo),
          localGitExecOptions: { ...localGitOptions, admissionTier: 'interactive' }
        })
      },
      { wake: true, wslDistro: localGitOptions.wslDistro }
    )
  })
}
