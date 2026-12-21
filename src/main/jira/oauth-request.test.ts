import { afterEach, expect, it, vi } from 'vitest'
import {
  jiraRequest,
  jiraRequestBinary,
  setJiraFetchTransport,
  type JiraClientForSite
} from './authenticated-request'

afterEach(() => setJiraFetchTransport(null))

it('refuses OAuth requests outside the configured Jira gateway prefix before obtaining a token', async () => {
  const authorization = vi.fn(async () => 'Bearer seeded')
  const transport = vi.fn(async () => Response.json({ ok: true }))
  setJiraFetchTransport(transport)
  const client: JiraClientForSite = {
    site: {
      id: 'seed-site',
      accountId: 'seed-user',
      email: '',
      displayName: 'Test',
      authType: 'oauth',
      siteUrl: 'https://seed.atlassian.net',
      apiBaseUrl: 'https://api.atlassian.com/ex/jira/seed-cloud'
    },
    authorization: '',
    tokenProvider: { authorization }
  }
  await expect(jiraRequest(client, '/../../other')).rejects.toThrow('configured gateway')
  await expect(
    jiraRequestBinary(client, 'https://api.atlassian.com/ex/jira/another/rest/file')
  ).rejects.toThrow('Jira attachment URL must use the configured site origin.')
  await expect(
    jiraRequest(
      { ...client, site: { ...client.site, apiBaseUrl: undefined } },
      '/rest/api/3/myself'
    )
  ).rejects.toThrow('Missing Jira OAuth gateway')
  expect(authorization).not.toHaveBeenCalled()
  expect(transport).not.toHaveBeenCalled()
  await expect(jiraRequest(client, '/rest/api/3/myself')).resolves.toEqual({ ok: true })
  expect(transport).toHaveBeenCalledWith(
    'https://api.atlassian.com/ex/jira/seed-cloud/rest/api/3/myself',
    expect.objectContaining({ redirect: 'error', headers: expect.any(Headers) }),
    undefined
  )
})
