import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { resolveGhAccountRequiredHost } from '../../github/accounts/account-binding-required-host'
import { diagnoseGhAuth } from '../../github/accounts/auth-diagnose'
import { getAuthenticatedViewer } from '../../github/client/fetch/authenticated-viewer'
import {
  listGhAccountBindingInventory,
  validateGhAccountBinding
} from '../../github/accounts/gh-account-binding-inventory'
import { getRateLimit } from '../../github/api/rate-limit'
import type { Store } from '../../persistence/loading-store/store'
import { assertRegisteredGitHubRepo, getGitHubLocalGitOptionArgs } from './github-repo-routing'

export function registerGitHubAccountHandlers(
  store: Store,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  ipc.handle('gh:viewer', () => getAuthenticatedViewer())
  ipc.handle('gh:rateLimit', (_event, args?: { force?: boolean }) =>
    getRateLimit(args?.force ? { force: true } : undefined)
  )

  ipc.handle('gh:diagnoseAuth', (_event, args?: { host?: string }) => diagnoseGhAuth(args?.host))

  ipc.handle(
    'gh:listBindableAccounts',
    async (_event, args: { repoPath: string; repoId?: string; refreshCapability?: boolean }) => {
      const repo = assertRegisteredGitHubRepo(args, store)
      const localGitOptions = getGitHubLocalGitOptionArgs(store, repo)[0] ?? {}
      const requiredHost = await resolveGhAccountRequiredHost(repo, localGitOptions)
      return listGhAccountBindingInventory(localGitOptions, {
        refreshCapability: args.refreshCapability === true,
        ...(requiredHost ? { requiredHost } : {})
      })
    }
  )

  ipc.handle(
    'gh:validateAccountBinding',
    async (_event, args: { repoPath: string; repoId?: string; host: string; user: string }) => {
      const repo = assertRegisteredGitHubRepo(args, store)
      const localGitOptions = getGitHubLocalGitOptionArgs(store, repo)[0] ?? {}
      const requiredHost = await resolveGhAccountRequiredHost(repo, localGitOptions)
      return validateGhAccountBinding(
        { host: args.host, user: args.user },
        localGitOptions,
        requiredHost ? { requiredHost } : {}
      )
    }
  )
}
