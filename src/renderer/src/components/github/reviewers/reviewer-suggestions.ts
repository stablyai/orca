import type { GitHubAssignableUser } from '../../../../../shared/github/pull-requests/pull-request-types'

/** Seed users first, with the avatar (and optionally the name) they lack filled in from metadata. */
export function mergeReviewerSuggestions(
  users: GitHubAssignableUser[],
  seedUsers: GitHubAssignableUser[],
  { backfillSeedNames }: { backfillSeedNames: boolean }
): GitHubAssignableUser[] {
  const byLogin = new Map<string, GitHubAssignableUser>()
  for (const user of [...seedUsers, ...users]) {
    const key = user.login.toLowerCase()
    const existing = byLogin.get(key)
    if (!existing) {
      byLogin.set(key, user)
      continue
    }
    const fillsName = backfillSeedNames && !existing.name && Boolean(user.name)
    if ((!existing.avatarUrl && user.avatarUrl) || fillsName) {
      byLogin.set(key, {
        ...existing,
        avatarUrl: existing.avatarUrl || user.avatarUrl,
        name: backfillSeedNames ? (existing.name ?? user.name) : existing.name
      })
    }
  }
  return Array.from(byLogin.values()).sort((a, b) => a.login.localeCompare(b.login))
}
