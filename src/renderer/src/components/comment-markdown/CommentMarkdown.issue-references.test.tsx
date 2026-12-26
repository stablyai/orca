import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import CommentMarkdown from './CommentMarkdown'

describe('CommentMarkdown issue references', () => {
  it('links bare GitLab references and leaves owner/repo#N and oversized numbers as text', () => {
    const markup = renderToStaticMarkup(
      <CommentMarkdown
        content="see #7, other/lib#8 and #12345678901234567890"
        gitlabProject={{ host: 'git.acme.dev', path: 'team/sub/app' }}
      />
    )

    expect(markup).toContain('href="https://git.acme.dev/team/sub/app/-/issues/7"')
    expect(markup.match(/<a /g)).toHaveLength(1)
  })

  it('decodes percent-encoded GitLab path segments before encoding them once', () => {
    const markup = renderToStaticMarkup(
      <CommentMarkdown
        content="see #7"
        gitlabProject={{ host: 'gitlab.com', path: '%73quad/app' }}
      />
    )

    expect(markup).toContain('href="https://gitlab.com/squad/app/-/issues/7"')
  })
})
