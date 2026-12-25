// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import CommentMarkdown from './CommentMarkdown'

afterEach(cleanup)

const RAW_TEXT_ELEMENTS =
  'title, textarea, style, xmp, iframe, noembed, noframes, script, plaintext'

function text(container: HTMLElement): string {
  return (container.textContent ?? '').replace(/\s+/g, ' ').trim()
}

// The props the PR page gives a comment or description body (pull-request-page/conversation/comment-card.tsx).
function renderPrComment(content: string): HTMLElement {
  return render(
    <CommentMarkdown
      content={content}
      variant="document"
      githubRepo={{ owner: 'acme', repo: 'app' }}
    />
  ).container
}

// Expected text is GitHub's own rendering of each body (POST /markdown, mode gfm): GFM's
// tagfilter escapes <script>, <style>, <title>, <textarea> and the other raw-text tags.
const cases: [body: string, github: string][] = [
  [
    'Move the <script> tag below the stylesheet link, then reload the page.',
    'Move the <script> tag below the stylesheet link, then reload the page.'
  ],
  [
    'Steps to reproduce:\n\n<script>\n  window.__APP_STATE__ = { user: null }\n</script>\n\nThen reload the page.',
    'Steps to reproduce: <script> window.__APP_STATE__ = { user: null } </script> Then reload the page.'
  ],
  [
    'Close it with </script>; <SCRIPT> and <Style> are filtered too, and so is <script/>.',
    'Close it with </script>; <SCRIPT> and <Style> are filtered too, and so is <script/>.'
  ]
]

describe('PR comment Markdown with raw-text HTML tags in the body', () => {
  it.each(cases)('the PR page shows %j as GitHub does', (body, github) => {
    const page = renderPrComment(body)

    expect(text(page)).toBe(github)
    // The tags show as text and never reach the page as elements.
    expect(page.querySelector(RAW_TEXT_ELEMENTS)).toBeNull()
  })

  // The HTML parser also ends a tag name at a form feed or `/`, so such an opener must be escaped
  // with its closer, or the escaped closer would leave the script open over the text after it.
  it.each(['<script/foo>', '<script\f>'])(
    'keeps the text after %j and its closing tag',
    (opener) => {
      const page = renderPrComment(`<div>\n${opener}KEEP</script>\n</div>\n\nAfter the script.`)

      expect(text(page)).toContain('After the script.')
      expect(page.querySelector(RAW_TEXT_ELEMENTS)).toBeNull()
    }
  )
})
