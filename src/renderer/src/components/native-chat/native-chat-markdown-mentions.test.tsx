import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'
import { createNativeChatMentionExtension } from './native-chat-markdown-mentions'

const extension = createNativeChatMentionExtension(
  [],
  true,
  false,
  new Map([['U01ABC', 'Alice Asker']])
)

function rendered(content: string): string {
  return renderToStaticMarkup(
    <CommentMarkdown content={content} extension={extension} unknownHtmlAsText math />
  )
    .replace(/\s(?:class|dir)="[^"]*"/g, '')
    .replace(/\n/g, '')
}

it('draws Slack tokens inside a raw HTML block as mention chips', () => {
  expect(
    rendered(
      '<details><summary>Ping <!here> and <@U01ABC></summary>Body <!here> <@U01ABC> <code><@U01ABC></code></details>'
    )
  ).toBe(
    '<div><details><summary>Ping <span data-orca-mention="true">@here</span> and <span data-orca-mention="true">@Alice Asker</span></summary>Body <span data-orca-mention="true">@here</span> <span data-orca-mention="true">@Alice Asker</span> <code>&lt;@U01ABC&gt;</code></details></div>'
  )
})
