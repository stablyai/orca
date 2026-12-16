export const CHAT_TEMPORARY_RETENTION_MS = 7 * 24 * 60 * 60_000

export type ChatTemporaryGitExpiry = { expireGitSandboxes: boolean; retentionMs?: number }

export function nativeChatTemporaryGitExpiry(settings: {
  workspaceCleanupPolicy?: unknown
}): ChatTemporaryGitExpiry {
  const policy = settings.workspaceCleanupPolicy
  if (!policy || typeof policy !== 'object' || !('inactive' in policy)) {
    return { expireGitSandboxes: false }
  }
  const rule = policy.inactive
  if (
    !rule ||
    typeof rule !== 'object' ||
    !('enabled' in rule) ||
    rule.enabled !== true ||
    !('action' in rule) ||
    rule.action !== 'delete' ||
    !('discardLocalChanges' in rule) ||
    rule.discardLocalChanges !== true ||
    !('afterDays' in rule) ||
    typeof rule.afterDays !== 'number' ||
    !Number.isFinite(rule.afterDays) ||
    rule.afterDays < 1
  ) {
    return { expireGitSandboxes: false }
  }
  return {
    expireGitSandboxes: true,
    retentionMs: Math.max(CHAT_TEMPORARY_RETENTION_MS, rule.afterDays * 24 * 60 * 60_000)
  }
}
