import { expect, it, vi } from 'vitest'

const { jiraRequest, getClients } = vi.hoisted(() => ({
  jiraRequest: vi.fn(),
  getClients: vi.fn(async () => [
    { site: { id: 's', authType: 'server', siteUrl: 'https://jira.example.com/jira' } }
  ])
}))
vi.mock('./client', () => ({
  getClients,
  clearToken: vi.fn(),
  isAuthError: () => false
}))
vi.mock('./authenticated-request', () => ({ apiBasePath: () => '/rest/api/2', jiraRequest }))
vi.mock('./jira-agile-fields', () => ({
  getAgileFieldIds: async () => ({}),
  agileFieldIdList: () => []
}))

import { getIssueComments } from './jira-issue-comments'
import { getIssue } from './jira-issue-read'
import { searchIssues } from './jira-issue-search'

// Bodies as a Jira Data Center site returns them: the stored wiki markup and the HTML it renders.
const WIKI = `h3. Steps
# Call {{getBinary(i)}} or read(i)
# See [the docs|https://example.com/a_b] and PROJ-7
#* nested *bold* 10^6^ !shot 1.png|thumbnail! !b.png!
{code:java}
// *not bold*
int a = 1;
{code}
||Mode||Works||
|sync|(/)|
|async| |
[Share|file://srv/a.docx] [tel:123]
Check the video.
!demo 1.mp4!`
const HTML = `<h3><a name="Steps"></a>Steps</h3>
<ol>
	<li>Call <tt>getBinary(i)</tt> or read<img class="emoticon" src="/jira/images/icons/emoticons/information.png" height="16" width="16" align="absmiddle" alt="" border="0"/></li>
	<li>See <a href="https://example.com/a_b" class="external-link" rel="nofollow">the docs</a> and <a href="https://jira.example.com/jira/browse/PROJ-7" title="Done" class="issue-link" data-issue-key="PROJ-7"><del>PROJ-7</del></a>
	<ul>
		<li>nested <b>bold</b> 10<sup>6</sup> <span class="image-wrap" style=""><a id="5_thumb" href="/jira/secure/attachment/5/5_shot+1.png" title="shot 1.png"><img src="/jira/secure/thumbnail/5/_thumb_5.png" style="border: 0px solid black" /></a></span> <span class="image-wrap" style=""><img src="/jira/secure/attachment/6/6_b.png" style="border: 0px solid black" /></span></li>
	</ul>
	</li>
</ol>

<div class="code panel" style="border-width: 1px;"><div class="codeContent panelContent">
<pre class="code-java"><span class="code-comment">// *not bold*
</span><span class="code-object">int</span> a = 1;
</pre>
</div></div>
<div class='table-wrap'>
<table class='confluenceTable'><tbody>
<tr>
<th class='confluenceTh'>Mode</th>
<th class='confluenceTh'>Works</th>
</tr>
<tr>
<td class='confluenceTd'>sync</td>
<td class='confluenceTd'><img class="emoticon" src="/jira/images/icons/emoticons/check.png" alt="" border="0"/></td>
</tr>
<tr>
<td class='confluenceTd'>async</td>
<td class='confluenceTd'>&nbsp;</td>
</tr>
</tbody></table>
</div>
<p><a href="file://srv/a.docx" class="external-link" rel="nofollow">Share</a> <a href="tel:123" class="external-link" rel="nofollow">tel:123</a></p>
<p>Check the video.<br/>
<div class="embeddedObject"><object data="/jira/secure/attachment/9/9_demo+1.mp4"><param name="autoplay" value="false"/><embed src="/jira/secure/attachment/9/9_demo+1.mp4"/></object></div></p>`
const MARKDOWN = `### Steps

1. Call \`getBinary(i)\` or read(i)
2. See [the docs](https://example.com/a_b) and [PROJ-7](https://jira.example.com/jira/browse/PROJ-7)
   - nested **bold** 10^6 [shot 1.png](https://jira.example.com/jira/secure/attachment/5/5_shot+1.png) [b.png](https://jira.example.com/jira/secure/attachment/6/6_b.png)

\`\`\`java
// *not bold*
int a = 1;
\`\`\`

| Mode | Works |
| - | - |
| sync | (/) |
| async | |

Share (file://srv/a.docx) tel:123

Check the video.

[demo 1.mp4](https://jira.example.com/jira/secure/attachment/9/9_demo+1.mp4)`

it('shows a Jira Server description and comment as Jira renders them', async () => {
  jiraRequest.mockImplementation(async (_client: unknown, path: string) =>
    path.includes('/comment')
      ? { total: 1, comments: [{ id: '1', body: WIKI, renderedBody: HTML }] }
      : { key: 'A-1', fields: { description: WIKI }, renderedFields: { description: HTML } }
  )
  expect((await getIssue('A-1'))?.description).toBe(MARKDOWN)
  expect((await getIssueComments('A-1'))[0]?.body).toBe(MARKDOWN)
  // One read each: attachment images stay links and fetch nothing more.
  expect(jiraRequest).toHaveBeenCalledTimes(2)
})

it('shows Jira Server attachment images as references on clients that ask for them', async () => {
  const image = (id: string, name: string): string =>
    `<img src="/jira/secure/attachment/${id}/${id}_${name}" />`
  jiraRequest.mockResolvedValue({
    key: 'A-1',
    fields: {
      description: '!a.svg! !b.png!',
      attachment: [
        { id: '7', filename: 'a.svg', mimeType: 'image/svg+xml', size: 1, content: 'https://x/7' },
        { id: '8', filename: 'b.png', mimeType: 'image/png', size: 1, content: 'https://x/8' }
      ]
    },
    renderedFields: { description: `<p>${image('7', 'a.svg')} ${image('8', 'b.png')}</p>` }
  })
  expect((await getIssue('A-1', null, false, 'reference'))?.description).toMatch(
    /^\[a\.svg\]\(https:\/\/jira\.example\.com\/jira\/secure\/attachment\/7\/7_a\.svg\) !\[b\.png\]\(orca-jira-image:\/\/attachment\/[\da-f-]+\)$/
  )
})

it.each([
  ['Jira sends no HTML', 'plain *text*', undefined],
  ['the HTML nests too deeply', 'plain *text*', '<b>'.repeat(20_000)],
  ['the HTML has too many elements', 'plain *text*', '<p>a</p>'.repeat(20_000)],
  ['the HTML has too many lines', 'plain *text*', `<pre>${'a\n'.repeat(6000)}</pre>`],
  ['Orca stored it as Markdown', '**Fixed**\n# Step', '<p>**Fixed**</p><ol><li>Step</li></ol>']
])('keeps the stored text when %s', async (_reason, description, html) => {
  jiraRequest.mockResolvedValue({
    key: 'A-1',
    fields: { description },
    renderedFields: { description: html }
  })
  expect((await getIssue('A-1'))?.description).toBe(description)
})

it('follows a capped Jira Server search page through the last issue', async () => {
  const issues = Array.from({ length: 73 }, (_, i) => ({ key: `A-${i + 1}` }))
  jiraRequest.mockImplementation(async (_client, _path, { body }) => {
    const { startAt, maxResults } = JSON.parse(body)
    if (startAt === 50 && maxResults === 50) {
      return { startAt: 50, maxResults: 50, total: 73, issues: issues.slice(50) }
    }
    return { startAt: 0, maxResults: 50, total: 73, issues: issues.slice(0, 50) }
  })

  const keys = (await searchIssues('project = A', 100)).map((issue) => issue.key)
  expect(keys).toHaveLength(73)
  expect(keys.slice(49, 51)).toEqual(['A-50', 'A-51'])
  expect(keys.at(-1)).toBe('A-73')
})

it('follows a short Jira Server page marked non-final without a total', async () => {
  jiraRequest
    .mockResolvedValueOnce({ maxResults: 3, isLast: false, issues: [{ key: 'A-1' }] })
    .mockResolvedValue({ isLast: true, issues: [{ key: 'A-2' }] })

  expect((await searchIssues('project = A', 3)).map((issue) => issue.key)).toEqual(['A-1', 'A-2'])
})

it('stops when Jira Server repeats the first page without startAt', async () => {
  jiraRequest.mockResolvedValue({ total: 4, issues: [{ key: 'A-1' }, { key: 'A-2' }] })

  expect((await searchIssues('project = A', 4)).map((issue) => issue.key)).toEqual(['A-1', 'A-2'])
})

it('rejects a first Jira Server page with a nonzero startAt', async () => {
  jiraRequest.mockResolvedValue({ startAt: 1, total: 2, issues: [{ key: 'A-2' }] })

  await expect(searchIssues('project = A', 2)).rejects.toThrow(
    'Jira returned an invalid issue page.'
  )
})

it('keeps earlier Jira Server issues without appending a repeated page', async () => {
  jiraRequest
    .mockResolvedValueOnce({ startAt: 0, total: 3, issues: [{ key: 'A-1' }] })
    .mockResolvedValue({ startAt: 1, total: 3, issues: [{ key: 'A-2' }] })

  expect((await searchIssues('project = A', 3)).map((issue) => issue.key)).toEqual(['A-1', 'A-2'])
})

it('stops at the reported Jira Server total even when the page is full', async () => {
  const offsets: number[] = []
  jiraRequest.mockImplementation(async (_client, _path, { body }) => {
    offsets.push(JSON.parse(body).startAt)
    return { startAt: 0, maxResults: 1, total: 1, issues: [{ key: 'A-1' }] }
  })

  expect((await searchIssues('project = A', 2)).map((issue) => issue.key)).toEqual(['A-1'])
  expect(offsets).toEqual([0])
})

it('follows a short Jira Cloud search page up to the requested issue limit', async () => {
  getClients.mockResolvedValueOnce([
    { site: { id: 'cloud', authType: 'cloud', siteUrl: 'https://team.atlassian.net' } }
  ])
  jiraRequest.mockImplementation(async (_client, _path, { body }) => {
    const { nextPageToken, maxResults } = JSON.parse(body)
    if (nextPageToken === 'more' && maxResults === 1) {
      return { issues: [{ key: 'A-2' }], nextPageToken: 'later' }
    }
    return { issues: [{ key: 'A-1' }], nextPageToken: 'more' }
  })
  expect((await searchIssues('project = A', 2)).map((issue) => issue.url)).toEqual([
    'https://team.atlassian.net/browse/A-1',
    'https://team.atlassian.net/browse/A-2'
  ])
})

it('keeps the Jira Cloud issues already found when a later page fails', async () => {
  getClients.mockResolvedValueOnce([
    { site: { id: 'cloud', authType: 'cloud', siteUrl: 'https://team.atlassian.net' } }
  ])
  jiraRequest.mockImplementation(async (_client, _path, { body }) => {
    if (JSON.parse(body).nextPageToken) {
      throw new Error('Too many requests')
    }
    return { issues: [{ key: 'A-1' }], nextPageToken: 'more' }
  })
  expect((await searchIssues('project = A', 2)).map((issue) => issue.url)).toEqual([
    'https://team.atlassian.net/browse/A-1'
  ])
})

it('keeps the first Jira Cloud page of every site when a later page never answers', async () => {
  vi.useFakeTimers()
  try {
    getClients.mockResolvedValue(
      ['a', 'b'].map((id) => ({
        site: { id, authType: 'cloud', siteUrl: `https://${id}.atlassian.net` }
      }))
    )
    jiraRequest.mockImplementation((client, _path, { body, signal }) => {
      if (client.site.id === 'b') {
        return Promise.resolve({ issues: [{ key: 'B-1' }], isLast: true })
      }
      if (!JSON.parse(body).nextPageToken) {
        return Promise.resolve({ issues: [{ key: 'A-1' }], nextPageToken: 'more' })
      }
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason))
      })
    })

    const search = searchIssues('project = A', 5, 'all')
    await vi.advanceTimersByTimeAsync(10_000)
    expect((await search).map((issue) => issue.key).sort()).toEqual(['A-1', 'B-1'])

    const caller = new AbortController()
    const cancelled = expect(
      searchIssues('project = A', 5, 'all', caller.signal)
    ).rejects.toMatchObject({ name: 'AbortError' })
    await vi.advanceTimersByTimeAsync(0)
    caller.abort()
    await cancelled
  } finally {
    vi.useRealTimers()
  }
})
