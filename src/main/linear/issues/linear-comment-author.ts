import type { LinearUserSummary } from '#shared/linear/agent-result-types'

export const COMMENT_AUTHOR_FIELDS = `
  user { id displayName avatarUrl }
  externalUser { displayName avatarUrl }
  botActor { name userDisplayName avatarUrl }
`

export type RawCommentActors = {
  user?: LinearUserSummary | null
  externalUser?: LinearUserSummary | null
  botActor?: {
    name?: string | null
    userDisplayName?: string | null
    avatarUrl?: string | null
  } | null
}

// A comment from Slack or an integration has no Linear user.
export function readCommentAuthor(comment: RawCommentActors): LinearUserSummary | null {
  const bot = comment.botActor
  const botName = bot?.userDisplayName ?? bot?.name
  return (
    comment.user ??
    comment.externalUser ??
    (botName ? { displayName: botName, avatarUrl: bot?.avatarUrl } : null)
  )
}
