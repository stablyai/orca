// Forks and distributors set these at build time to update from their own releases and sign with their own team.
// Unset or empty keeps the official values; malformed values fail the build instead of shipping a broken updater.

const RELEASE_REPO_RE = /^[A-Za-z0-9-]+\/(?!\.\.?$)[A-Za-z0-9._-]+$/
const MAC_TEAM_ID_RE = /^[A-Z0-9]{10}$/

function readOverride(env, variable, pattern, expected) {
  const value = env[variable]
  if (value === undefined || value === '') {
    return null
  }
  if (!pattern.test(value)) {
    throw new Error(`${variable} must be ${expected}, got ${JSON.stringify(value)}.`)
  }
  return value
}

/** GitHub `owner/repo` in canonical casing for the stable/RC updater; null keeps stablyai/orca. */
function releaseRepoOverride(env = process.env) {
  return readOverride(env, 'ORCA_RELEASE_REPO', RELEASE_REPO_RE, 'a GitHub owner/repo')
}

/** Apple Developer ID team that must have signed release mac builds, or null for Stably's team. */
function macTeamIdOverride(env = process.env) {
  return readOverride(env, 'ORCA_MAC_TEAM_ID', MAC_TEAM_ID_RE, 'a 10-character Apple team ID')
}

module.exports = { releaseRepoOverride, macTeamIdOverride }
