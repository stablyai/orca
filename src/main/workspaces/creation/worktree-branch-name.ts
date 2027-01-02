import {
  assertBranchPrefixValid,
  getBranchPrefixIssue,
  isCustomBranchPrefixTooLong,
  MAX_CUSTOM_BRANCH_PREFIX_LENGTH,
  normalizeBranchPrefix,
  selectBranchPrefixInput
} from '#shared/git/branches/branch-prefix'

/** Expose a normalized prefix so callers avoid double-prefixing and invalid slash combinations. */
export function getConfiguredBranchPrefix(
  settings: Parameters<typeof selectBranchPrefixInput>[0],
  gitUsername: string | null
): string | null {
  const raw = settings.storedBranchPrefix ?? selectBranchPrefixInput(settings, gitUsername)
  return raw ? normalizeBranchPrefix(raw) || null : null
}

/** Git usernames are exempt: people cannot shorten them here. */
export function hasTooLongCustomPrefix(
  settings: Parameters<typeof selectBranchPrefixInput>[0]
): boolean {
  return (
    settings.branchPrefix === 'custom' &&
    isCustomBranchPrefixTooLong(settings.branchPrefixCustom ?? '')
  )
}

export function computeBranchName(
  sanitizedName: string,
  settings: Parameters<typeof selectBranchPrefixInput>[0],
  gitUsername: string | null
): string {
  const prefix = getConfiguredBranchPrefix(settings, gitUsername)
  return prefix ? `${prefix}/${sanitizedName}` : sanitizedName
}

/** Validate prefix settings early so creation errors identify configuration rather than opaque Git failures. */
export function computeValidatedBranchName(
  sanitizedName: string,
  settings: Parameters<typeof selectBranchPrefixInput>[0],
  gitUsername: string | null,
  gitPlatform: NodeJS.Platform
): string {
  const prefix = getConfiguredBranchPrefix(settings, gitUsername)
  if (prefix === null) {
    return sanitizedName
  }
  if (getBranchPrefixIssue(prefix, gitPlatform) !== null) {
    // Git username lookup can return error payloads; skip invalid derived prefixes but reject custom ones.
    if (settings.branchPrefix === 'git-username') {
      return sanitizedName
    }
    assertBranchPrefixValid(prefix, gitPlatform)
  }
  if (hasTooLongCustomPrefix(settings)) {
    throw new Error(
      `Branch prefix must be ${MAX_CUSTOM_BRANCH_PREFIX_LENGTH} characters or fewer — shorten it in Settings → Git`
    )
  }
  return `${prefix}/${sanitizedName}`
}
