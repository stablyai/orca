import type { ClaudeProfileRouter } from '../profiles/routing/claude-profile-router'
import type { ClaudeFolderLogin } from '../sign-in/claude-account-folder'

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
export type DefaultLogin = {
  configDir: string | undefined
  login: ClaudeFolderLogin | null
  copied: boolean
}

export async function prefetchDefaultLogin(
  router: ListingRouter & Pick<SelectionRouter, 'userConfigDir'>
): Promise<DefaultLogin | undefined> {
  const configDir = router.userConfigDir()
  try {
    const login = await router.systemDefaultLoginAsync()
    const copied = login ? await router.copiedLoginIntoSystemDefaultAsync() : false
    return { configDir, login, copied }
  } catch {
    // A failed prefetch falls back to the normal listing. A successful null skips the lookup.
    return undefined
  }
}
