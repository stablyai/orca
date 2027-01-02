import { expect, it } from 'vitest'
import { adfToMarkdownText } from '../adf-markdown'
import type { JiraClientForSite } from '../authenticated-request'
import { collectIssueMediaRequest, prepareMediaResolver } from '../jira-issue-media'

const client: JiraClientForSite = {
  site: {
    id: 'site-1',
    siteUrl: 'https://example.atlassian.net',
    email: 'qa@example.test',
    displayName: 'QA',
    accountId: 'qa',
    authType: 'cloud'
  },
  authorization: 'Bearer x'
}
const attachment = [
  { id: '10', filename: 'repro.mov', mimeType: 'video/quicktime', size: 5_000_000 },
  { id: '11', filename: 'before.png', mimeType: 'image/png', size: 200_000 },
  { id: '12', filename: 'after.png', mimeType: 'image/png', size: 200_000 },
  // Jira stores a second image.png under this name but keeps the short alt.
  { id: '13', filename: 'image (m-13).png', mimeType: 'image/png', size: 200_000 },
  { id: '14', filename: 'huge.png', mimeType: 'image/png', size: 9_000_000 }
]
const url = (id: string) => `/rest/api/3/attachment/content/${id}`
const img = (id: string) => `<p><img src="https://example.atlassian.net${url(id)}" /></p>`
const video = `<object data="${url('10')}?stream=true"><embed src="${url('10')}?stream=true" /></object>`
const link = `<p><a href="${url('10')}" class="external-link">${url('10')}</a></p>`

it.each([
  ['no other file', ['before.png', 'after.png'], img('11') + img('12')],
  ['a video first', ['repro.mov', 'before.png', 'after.png'], video + img('11') + img('12')],
  ['a video Jira cannot embed', ['repro.mov', 'before.png', 'after.png'], img('11') + img('12')],
  ['an oversized image first', ['huge.png', 'image.png'], img('14') + img('13')],
  ['a text link to a file first', ['image.png', 'after.png'], link + img('13') + img('12')],
  ['an image shown by URL first', ['by-url', 'image.png'], img('11') + img('13')]
])('pairs every Jira screenshot with its own attachment: %s', async (_case, alts, description) => {
  const doc = {
    type: 'doc',
    content: alts.map((alt) => ({
      type: 'mediaSingle',
      content: [
        {
          type: 'media',
          attrs:
            alt === 'by-url'
              ? { type: 'external', url: `https://example.atlassian.net${url('11')}`, alt }
              : { type: 'file', id: `m-${alt}`, alt }
        }
      ]
    }))
  }
  const issue = { fields: { description: doc, attachment }, renderedFields: { description } }
  const request = collectIssueMediaRequest(issue, 'reference')
  const media = request && (await prepareMediaResolver(client, request, 'reference'))

  const shown = adfToMarkdownText(doc, media?.options).replace(/\(orca-jira-image:[^)]*\)/g, '')

  const expected: Record<string, string> = {
    'repro.mov': '*[repro.mov]*',
    'before.png': '![before.png]',
    'after.png': '![after.png]',
    'image.png': '![image (m-13).png]',
    'huge.png': '*[huge.png]*',
    'by-url': `![by-url](https://example.atlassian.net${url('11')})`
  }
  expect(shown.split('\n\n')).toEqual(alts.map((alt) => expected[alt]))
})
