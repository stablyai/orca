import type {
  ClaudeManagedAccount,
  ClaudeRateLimitAccountsState
} from '../../../shared/agent-accounts/managed-account-types'
import type { ClaudeProfileRouter } from '../profiles/routing/claude-profile-router'
import {
  type ClaudeFolderLogin,
  claudeStateFile,
  claudeStateFileAsync,
  isSameClaudeLogin,
  readClaudeFolderLogin,
  readClaudeFolderLoginAsync
} from '../sign-in/claude-account-folder'

export type ListingRouter = Pick<
  ClaudeProfileRouter,
  'userHome' | 'systemDefaultLoginAsync' | 'copiedLoginIntoSystemDefaultAsync'
>
type Router = Pick<
  ClaudeProfileRouter,
  'accountHome' | 'userConfigDir' | 'copiedLoginIntoSystemDefault' | 'coveredBySystemDefault'
>
type ListingLogins = {
  login: ClaudeFolderLogin | null
  copied: boolean
  folders: ReadonlyMap<string, ClaudeFolderLogin | null>
}
export type ListingMode = 'folders' | ListingLogins

export async function readListingLogins(
  router: Router & ListingRouter,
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

export function systemDefaultDetails(
  router: Router,
  mode?: ListingMode
): Partial<ClaudeRateLimitAccountsState> {
  if (mode === 'folders') {
    return {}
  }
  const login = mode
    ? mode.login
    : readClaudeFolderLogin(claudeStateFile(router.userConfigDir()), 5_000)
  if (!login) {
    return {}
  }
  const copied = mode ? mode.copied : router.copiedLoginIntoSystemDefault()
  return {
    systemDefaultEmail: login.email,
    ...(login.organizationUuid && { systemDefaultOrganizationUuid: login.organizationUuid }),
    ...(copied && { systemDefaultMayBeCopied: true })
  }
}

export function listingFolderLogin(
  router: Router,
  account: ClaudeManagedAccount,
  home: string,
  observed?: ListingLogins
): { login: ClaudeFolderLogin | null; covered: boolean } {
  // Null is a completed read. Only new or moved homes need another lookup.
  const prefetched = observed?.folders.get(home)
  if (observed && prefetched !== undefined) {
    return {
      login: prefetched,
      covered: !prefetched && observed.login !== null && isSameClaudeLogin(account, observed.login)
    }
  }
  const login = readClaudeFolderLogin(claudeStateFile(home))
  return { login, covered: !login && router.coveredBySystemDefault(account.id) }
}
