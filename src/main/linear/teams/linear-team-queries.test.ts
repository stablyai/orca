import { describe, expect, it, vi } from 'vitest'

vi.mock('../accounts/linear-account-client', () => ({
  getClients: async () => [{ workspace: { id: 'org-1', organizationName: 'Org' } }],
  isAuthError: () => false
}))
vi.mock('../accounts/linear-token-store', () => ({
  getCredentialError: () => null
}))
vi.mock('./linear-team-pages', () => ({
  fetchAllTeamLabels: async () => [],
  fetchAllTeamMembers: async () => [],
  fetchAllTeamsForWorkspace: async () =>
    ['ırak', 'iraq', 'İstiklal', 'Ideal'].map((name, at) => ({
      id: `team-${at}`,
      name,
      key: name.slice(0, 3).toUpperCase()
    })),
  fetchAllTeamStates: async () => []
}))
vi.mock('../requests/linear-request-concurrency', () => ({
  acquire: async () => {},
  release: () => {}
}))

const { listTeams } = await import('./linear-team-queries')

describe('listTeams', () => {
  // Turkish hosts pair I with ı and İ with i; a default-locale sort would serve clients of any
  // language a different team order per host.
  it('orders team names like the pinned en collator regardless of the host locale', () => {
    return expect(listTeams()).resolves.toMatchObject(
      ['ırak', 'iraq', 'İstiklal', 'Ideal']
        .sort((a, b) => a.localeCompare(b, 'en'))
        .map((name) => ({ name }))
    )
  })
})
