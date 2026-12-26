export type ManagedAccountNameProvider = 'claude' | 'codex'

// Only a key for renames and display. The host login still selects with a null account id.
export const SYSTEM_DEFAULT_NAME_ID = 'system'

/** Older hosts either lack rename or look up the system login as a saved account. */
export function isUnsupportedAccountRename(
  error: { code: string; message: string },
  accountId?: string
): boolean {
  return (
    error.code === 'method_not_found' ||
    (accountId === SYSTEM_DEFAULT_NAME_ID &&
      error.code === 'runtime_error' &&
      (error.message === 'That Claude account no longer exists.' ||
        error.message === 'That Codex rate limit account no longer exists.'))
  )
}

/** Names live apart from account records so a rename never reads as a launch change. */
export type ManagedAccountDisplayNames = Partial<
  Record<ManagedAccountNameProvider, Record<string, string>>
>

export type ManagedAccountNameSettings = {
  /** Names for saved accounts and each provider’s host login. */
  managedAccountDisplayNames?: ManagedAccountDisplayNames
}

export const MANAGED_ACCOUNT_DISPLAY_NAME_MAX_LENGTH = 120

export const MANAGED_ACCOUNT_DISPLAY_NAME_TOO_LONG_MESSAGE = `Account names can be at most ${MANAGED_ACCOUNT_DISPLAY_NAME_MAX_LENGTH} characters.`

/** Blank restores the original label. */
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

export function getSystemDefaultDisplayName(
  names: ManagedAccountDisplayNames | null | undefined,
  provider: ManagedAccountNameProvider
): string | undefined {
  return getManagedAccountDisplayName(names, provider, SYSTEM_DEFAULT_NAME_ID)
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
export function getManagedAccountLookupNames(state: {
  accounts: readonly NamedManagedAccount[]
  systemDefaultDisplayName?: string
}): { id: string | null; names: (string | undefined)[] }[] {
  const saved = state.accounts.map(({ id, email, displayName }) => ({
    id,
    names: [email, displayName]
  }))
  // The host email may match a saved login. Only an explicit name adds a selector.
  return state.systemDefaultDisplayName
    ? [...saved, { id: null, names: [state.systemDefaultDisplayName] }]
    : saved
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
  State extends {
    accounts: readonly { id: string; displayName?: string }[]
    systemDefaultDisplayName?: string
  }
>(
  state: State,
  names: ManagedAccountDisplayNames | null | undefined,
  provider: ManagedAccountNameProvider
): State {
  if (!names) {
    return state
  }
  const systemDefaultDisplayName = getSystemDefaultDisplayName(names, provider)
  let changed = systemDefaultDisplayName !== state.systemDefaultDisplayName
  const accounts = state.accounts.map((account) => {
    const displayName = getManagedAccountDisplayName(names, provider, account.id)
    if (displayName === account.displayName) {
      return account
    }
    changed = true
    const { displayName: _previous, ...rest } = account
    return displayName ? { ...rest, displayName } : rest
  })
  return changed ? { ...state, accounts, systemDefaultDisplayName } : state
}
