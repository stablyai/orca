// Security boundary: host/Git text must stay React text, never translation markup.
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { parseBatchRowTemplate, PreservedBranchFailureRow } from './preserved-branch-failure-rows'

function row(template: string, branchName: string, reason: string): string {
  return renderToStaticMarkup(
    <PreservedBranchFailureRow
      template={template}
      branchName={branchName}
      copy={{ kind: 'reason', reason }}
    />
  )
}

describe('PreservedBranchFailureRow', () => {
  it('renders slot-like and HTML-like host text as escaped text', () => {
    const markup = row(
      '<branch/>: <reason/>',
      'a<reason/>b"<img src=x onerror=1>',
      '<0>x</0> & <b>'
    )
    expect(markup).not.toContain('<img')
    expect(markup.match(/<bdi/g)).toHaveLength(2)
    expect(markup).toContain('>a&lt;reason/&gt;b&quot;&lt;img src=x onerror=1&gt;</bdi>: <bdi')
    expect(markup).toContain('>&lt;0&gt;x&lt;/0&gt; &amp; &lt;b&gt;</bdi></li>')
  })

  it('follows a translation that reorders the slots', () => {
    const markup = row('<reason/> — <branch/>', 'feature', 'Host unavailable.')
    expect(markup).toMatch(/>Host unavailable\.<\/bdi> — <bdi[^>]*>feature<\/bdi><\/li>$/)
  })

  it.each([
    '<branch/>: <reason/> <branch/>',
    '<branch class="x"/>: <reason/>',
    '<branch><reason/></branch>',
    '<branch/>: <reason />',
    '<reason/> only'
  ])('falls back to English for a translation that breaks the slot contract: %s', (template) => {
    expect(parseBatchRowTemplate(template)).toBeNull()
    expect(row(template, 'feature', 'Host unavailable.')).toMatch(
      /^<li[^>]*><bdi[^>]*>feature<\/bdi>: <bdi[^>]*>Host unavailable\.<\/bdi><\/li>$/
    )
  })
})
