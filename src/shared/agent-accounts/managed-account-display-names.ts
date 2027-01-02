export type ManagedAccountNameProvider = 'claude' | 'codex'

/** User-chosen account names by saved account id; kept apart from account records so a rename never reads as a launch change. */
export type ManagedAccountDisplayNames = Partial<
  Record<ManagedAccountNameProvider, Record<string, string>>
>

export type ManagedAccountNameSettings = {
  /** Absent means every saved Claude/Codex account shows its sign-in email. */
  managedAccountDisplayNames?: ManagedAccountDisplayNames
}

export const MANAGED_ACCOUNT_DISPLAY_NAME_MAX_LENGTH = 120

export const MANAGED_ACCOUNT_DISPLAY_NAME_TOO_LONG_MESSAGE = `Account names can be at most ${MANAGED_ACCOUNT_DISPLAY_NAME_MAX_LENGTH} characters.`

/** Refuses a removal confirmed for a login the row no longer holds (a re-sign-in keeps its ID). */
export function assertManagedAccountEmail(
  expectedEmail: string | undefined,
  readEmail: () => string
): void {
  if (expectedEmail === undefined) {
    return
  }
  const email = readEmail()
  if (email !== expectedEmail) {
    throw new Error(
      `This account is now signed in as ${email}, not ${expectedEmail}. Nothing was removed; check it and try again.`
    )
  }
}

/** Blank clears the name; the account then shows its sign-in email. */
export function normalizeManagedAccountDisplayName(
  input: string | null | undefined
): string | null {
  const trimmed = (input ?? '').trim()
  if (!trimmed) {
    return null
  }
  if (trimmed.length > MANAGED_ACCOUNT_DISPLAY_NAME_MAX_LENGTH) {
    throw new Error(MANAGED_ACCOUNT_DISPLAY_NAME_TOO_LONG_MESSAGE)
  }
  return trimmed
}

export function getManagedAccountDisplayName(
  names: ManagedAccountDisplayNames | null | undefined,
  provider: ManagedAccountNameProvider,
  accountId: string
): string | undefined {
  const name = names?.[provider]?.[accountId]
  return typeof name === 'string' && name.trim() ? name : undefined
}

/** The next names map, or null when nothing changes (so callers skip the write). */
export function withManagedAccountDisplayName(
  names: ManagedAccountDisplayNames | null | undefined,
  provider: ManagedAccountNameProvider,
  accountId: string,
  displayName: string | null
): ManagedAccountDisplayNames | null {
  const current = names?.[provider] ?? {}
  if ((current[accountId] ?? null) === displayName) {
    return null
  }
  const next = { ...current }
  if (displayName === null) {
    delete next[accountId]
  } else {
    next[accountId] = displayName
  }
  return { ...names, [provider]: next }
}

type NamedAccount = { email: string; displayName?: string | null }

type NamedManagedAccount = { id: string; email: string; displayName?: string }

/** The names a user may call each account by; callers refuse a name several accounts share. */
export function getManagedAccountLookupNames(
  accounts: readonly NamedManagedAccount[]
): { id: string; names: (string | undefined)[] }[] {
  return accounts.map(({ id, email, displayName }) => ({ id, names: [email, displayName] }))
}

type OptionalEmailNamedAccount = {
  email: string | null
  displayName?: string | null
}

/** Two-line rows: the name leads and the email sits on the second line. */
export function getManagedAccountPrimaryLabel(account: NamedAccount): string {
  return account.displayName?.trim() || account.email
}

/** One-line labels keep the sign-in email beside a name so a re-pointed account can't pass as another. */
export function getManagedAccountInlineLabel(account: NamedAccount): string {
  const name = account.displayName?.trim()
  return name && name !== account.email ? `${name} (${account.email})` : account.email
}

/** Two-line rows when the provider may omit an email (e.g. Antigravity). */
export function getOptionalEmailAccountPrimaryLabel(
  account: OptionalEmailNamedAccount,
  fallback: string
): string {
  return account.displayName?.trim() || account.email || fallback
}

/** One-line label keeping the sign-in email beside a custom name when both exist. */
export function getOptionalEmailAccountInlineLabel(
  account: OptionalEmailNamedAccount,
  fallback: string
): string {
  const name = account.displayName?.trim()
  if (name) {
    return account.email && name !== account.email ? `${name} (${account.email})` : name
  }
  return account.email || fallback
}

type ClaudeOrganization = { organizationName?: string | null; organizationUuid?: string | null }

const englishOrganizationSuffix = (suffix: string): string => `Organization ···${suffix}`

/** Tells one email's Claude organizations apart; null when the organization is unknown. */
export function getClaudeOrganizationLabel(
  account: ClaudeOrganization,
  formatSuffix: (suffix: string) => string = englishOrganizationSuffix
): string | null {
  const uuid = account.organizationUuid?.trim()
  return account.organizationName?.trim() || (uuid ? formatSuffix(uuid.slice(-4)) : null)
}

/** Applies a host's saved names to its account list; returns the same list when nothing differs. */
export function withManagedAccountDisplayNames<
  State extends { accounts: readonly { id: string; displayName?: string }[] }
>(
  state: State,
  names: ManagedAccountDisplayNames | null | undefined,
  provider: ManagedAccountNameProvider
): State {
  if (!names) {
    return state
  }
  let changed = false
  const accounts = state.accounts.map((account) => {
    const displayName = getManagedAccountDisplayName(names, provider, account.id)
    if (displayName === account.displayName) {
      return account
    }
    changed = true
    const { displayName: _previous, ...rest } = account
    return displayName ? { ...rest, displayName } : rest
  })
  return changed ? { ...state, accounts } : state
}
