/** Match Git's `git_env_bool("GIT_CONFIG_NOSYSTEM", 0)` semantics. */
export function isGitConfigNoSystemEnabled(raw: string | undefined): boolean {
  if (raw === undefined) {
    return false
  }
  const normalized = raw.trim().toLowerCase()
  if (
    normalized === '' ||
    normalized === '0' ||
    normalized === 'false' ||
    normalized === 'no' ||
    normalized === 'off'
  ) {
    return false
  }
  if (normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on') {
    return true
  }
  if (/^-?\d+$/.test(normalized)) {
    return Number(normalized) !== 0
  }
  // Treat unrecognized values conservatively so system configs stay signed.
  return false
}
