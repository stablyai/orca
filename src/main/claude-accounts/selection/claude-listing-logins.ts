import type { ClaudeManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import type { ClaudeProfileRouter } from '../profiles/routing/claude-profile-router'
import {
  type ClaudeFolderLogin,
  claudeStateFileAsync,
  readClaudeFolderLoginAsync
} from '../sign-in/claude-account-folder'

export type ListingRouter = Pick<
  ClaudeProfileRouter,
  'userHome' | 'systemDefaultLoginAsync' | 'copiedLoginIntoSystemDefaultAsync'
>
export type SelectionRouter = Pick<
  ClaudeProfileRouter,
  | 'systemDefaultHome'
  | 'accountHome'
  | 'userConfigDir'
  | 'copiedLoginIntoSystemDefault'
  | 'coveredBySystemDefault'
>
type ListingLogins = {
  login: ClaudeFolderLogin | null
  copied: boolean
  folders: ReadonlyMap<string, ClaudeFolderLogin | null>
}
export type ListingMode = 'folders' | ListingLogins

export async function readListingLogins(
  router: SelectionRouter & ListingRouter,
  accounts: ClaudeManagedAccount[]
): Promise<ListingLogins | undefined> {
  const configDir = router.userConfigDir()
  const folders = new Map<string, ClaudeFolderLogin | null>()
  const [system] = await Promise.allSettled([
    router.systemDefaultLoginAsync(),
    ...accounts.map(async (account) => {
      if (account.managedAuthRuntime !== 'wsl') {
        const home = router.accountHome(account.id)
        const file = await claudeStateFileAsync(home, router.userHome)
        folders.set(home, await readClaudeFolderLoginAsync(file))
      }
    })
  ])
  const login = system.status === 'fulfilled' ? system.value : null
  const copied = login ? await router.copiedLoginIntoSystemDefaultAsync() : false
  // Shell environment resolution can change the default while reads are in flight.
  return configDir === router.userConfigDir() ? { login, copied, folders } : undefined
}
