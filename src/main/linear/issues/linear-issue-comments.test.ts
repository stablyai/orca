import { expect, it, vi } from 'vitest'
import { getIssueComments } from './linear-issue-comments'

vi.mock('../accounts/linear-account-client', () => ({
  getClients: async () => [{ workspace: { id: 'workspace-1' } }],
  getPublicFileUrlClient: () => ({
    client: { rawRequest: () => Promise.reject(new Error('fetch failed')) }
  }),
  isAuthError: () => false
}))

it('rejects when Linear comments cannot be read instead of reporting no comments', async () => {
  await expect(getIssueComments('issue-1')).rejects.toThrow('fetch failed')
})
