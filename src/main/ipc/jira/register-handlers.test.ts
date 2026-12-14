import { expect, it, vi } from 'vitest'
import { jiraRequest } from '../../jira/authenticated-request'
import { registerJiraHandlers } from './register-handlers'

vi.mock('../../jira/client', () => ({
  getClients: async () => [{ site: { id: 'site-1' }, authorization: '' }],
  clearToken: vi.fn(),
  isAuthError: () => false
}))
vi.mock('../../jira/authenticated-request', () => ({
  apiBasePath: () => '/rest/api/3',
  jiraRequest: vi.fn()
}))

it('rejects a strict comments read that failed instead of reporting no comments', async () => {
  const handlers = new Map<string, (event: never, args: unknown) => unknown>()
  registerJiraHandlers({
    handle: (channel, handler) => void handlers.set(channel, handler as never)
  } as Parameters<typeof registerJiraHandlers>[0])
  vi.mocked(jiraRequest).mockRejectedValue(new Error('fetch failed'))

  await expect(
    handlers.get('jira:issueComments')?.(undefined as never, {
      key: 'ENG-1',
      siteId: 'site-1',
      strict: true
    })
  ).rejects.toThrow('fetch failed')
})
