import { expect, it, vi } from 'vitest'

const { jiraRequest } = vi.hoisted(() => ({ jiraRequest: vi.fn() }))
vi.mock('./client', () => ({
  getClients: async () => [
    { site: { id: 's', authType: 'server', siteUrl: 'https://jira.example.com/jira' } }
  ],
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
|async| |`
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
</div>`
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
| async | |`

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

it('keeps the stored text when Jira Server sends no rendered body', async () => {
  jiraRequest.mockResolvedValue({ key: 'A-1', fields: { description: 'plain *text*' } })
  expect((await getIssue('A-1'))?.description).toBe('plain *text*')
})
