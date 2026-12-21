import { expect, it } from 'vitest'
import { buildPRCommentConversationReplyBody } from './pr-comment-conversation-reply-body'

it.each(['```sh\npnpm install\n```', 'a | b\n--- | ---\n1 | 2', '- [x] done', '> quoted'])(
  'keeps the Markdown block that opens a reply: %j',
  (body) => {
    expect(buildPRCommentConversationReplyBody('octocat', body)).toBe(`@octocat\n\n${body}`)
  }
)
