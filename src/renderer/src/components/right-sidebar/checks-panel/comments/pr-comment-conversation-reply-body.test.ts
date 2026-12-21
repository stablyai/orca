import { expect, it } from 'vitest'
import { buildPRCommentConversationReplyBody } from './pr-comment-conversation-reply-body'

it.each([
  '```sh\npnpm install\n```',
  'a | b\n--- | ---\n1 | 2',
  '- [x] done',
  '> quoted',
  '>quoted',
  '  > quoted',
  '    indented code',
  '\tindented code',
  ' \tindented code',
  '  \tindented code',
  '   \tindented code',
  '  \tplain',
  '---'
])('keeps the Markdown block that opens a reply: %j', (body) => {
  expect(buildPRCommentConversationReplyBody('octocat', body)).toBe(`@octocat\n\n${body}`)
})

it.each(['a > b', '***bold**', '-1 from me'])(
  'keeps a plain reply on the mention line: %j',
  (body) => {
    expect(buildPRCommentConversationReplyBody('octocat', body)).toBe(`@octocat ${body}`)
  }
)

it('trims plain replies but keeps indentation that turns the first line into Markdown', () => {
  expect(buildPRCommentConversationReplyBody('octocat', '  hello  ')).toBe('@octocat hello')
  expect(buildPRCommentConversationReplyBody('octocat', '   plain  ')).toBe('@octocat plain')
  expect(buildPRCommentConversationReplyBody('octocat', '\n    indented code\n')).toBe(
    '@octocat\n\n    indented code'
  )
})
