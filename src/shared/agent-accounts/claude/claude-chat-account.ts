/** A Claude account a chat runs under whatever the host selection is; `accountId` null is the
 *  System default. Absent means the chat follows the host selection. */
export type ClaudeAccountPin = { accountId: string | null }

/** Stored in place of a saved account's id to choose the System default. */
export const CLAUDE_CHAT_ACCOUNT_SYSTEM = 'system'

type Login = { email: string; organizationUuid?: string | null }

/** Names a Claude login across Orca account ids: removing and adding an account allocates a new id. */
export function claudeAccountLoginKey(login: Login): string {
  return `${login.organizationUuid ?? ''}:${login.email.trim().toLowerCase()}`
}

/** The account a chat runs under: its own once it has started, else its project's default.
 *  A started chat without one keeps following the host selection, as it always did. Its own
 *  account, once removed, is found again by its login when that login was saved again. */
export function claudeChatAccountChoice(chat: {
  account?: string
  login?: string
  started: boolean
  projectDefault?: string
  saved?: readonly ({ id: string } & Login)[]
}): string | undefined {
  const { account, login, saved = [] } = chat
  if (account === undefined) {
    return chat.started ? undefined : chat.projectDefault
  }
  if (!login || account === CLAUDE_CHAT_ACCOUNT_SYSTEM || saved.some((a) => a.id === account)) {
    return account
  }
  // Exact only: a login stored without its organization could be any organization's, so it
  // never matches an account that has one.
  const again = saved.filter((a) => claudeAccountLoginKey(a) === login)
  return again.length === 1 ? again[0].id : account
}

export function claudeAccountPinFromStored(
  stored: string | undefined
): ClaudeAccountPin | undefined {
  return stored ? { accountId: stored === CLAUDE_CHAT_ACCOUNT_SYSTEM ? null : stored } : undefined
}

/** One project's account changed in the map; null makes its new chats follow the selection.
 *  Applied to the host's current map, so choices for other projects are never replaced. */
export function withClaudeProjectAccount(
  current: Record<string, string> | undefined,
  projectId: string,
  account: string | null
): Record<string, string> {
  const rest = Object.fromEntries(Object.entries(current ?? {}).filter(([id]) => id !== projectId))
  return account === null ? rest : { ...rest, [projectId]: account }
}

/** A chat's stored login was saved before Claude reported its account's organization: `now`,
 *  the same account's login, names the same email with the organization. */
function claudeAccountLoginGainedOrganization(stored: string | undefined, now: string) {
  return stored !== undefined && stored !== now && stored.startsWith(':') && now.endsWith(stored)
}

type Bound = { claudeAccount?: string; claudeAccountLogin?: string }

/** Whether a bound chat's record follows its login to `next`: the same login saved again under
 *  a new id, or its own account's login completed. Saved, so later changes start from there. */
export function claudeChatAccountFollowsLogin(stored: Bound, next: Bound): boolean {
  if (next.claudeAccountLogin === undefined) {
    return false
  }
  return stored.claudeAccount === next.claudeAccount
    ? claudeAccountLoginGainedOrganization(stored.claudeAccountLogin, next.claudeAccountLogin)
    : stored.claudeAccountLogin === next.claudeAccountLogin
}
