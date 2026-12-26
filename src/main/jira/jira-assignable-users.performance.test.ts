import { expect, it, vi } from 'vitest'
import { listAssignableUsersForProject } from './jira-issue-create-metadata'

// #60871 expanded Cloud searches to 1000 users even when the first 50 fill the picker.
const fixture = vi.hoisted(() => ({ directory: new Set<number>(), transferred: 0 }))
const { directory } = fixture

vi.mock('./client', () => ({
  getClients: async () => [{ site: { authType: 'cloud' } }],
  isAuthError: () => false
}))

vi.mock('./authenticated-request', () => ({
  apiBasePath: () => '/rest/api/3',
  jiraRequest: async (_entry: unknown, path: string) => {
    const params = new URL(path, 'https://jira.invalid').searchParams
    const start = Number(params.get('startAt'))
    const end = start + Number(params.get('maxResults'))
    const rows = Array.from(fixture.directory)
      .filter((index) => index >= start && index < end)
      .map((index) => ({ accountId: String(index) }))
    fixture.transferred += rows.length
    return rows
  }
}))

it('preserves late assignable users after empty and short Cloud ranges within the first 1000', async () => {
  directory.clear()
  directory.add(999)
  directory.add(1000)
  const ids = async () =>
    (await listAssignableUsersForProject('PROJ')).map((user) => user.accountId)
  expect(await ids()).toEqual(['999'])
  directory.clear()
  directory.add(4)
  directory.add(50)
  directory.add(999)
  expect(await ids()).toEqual(['4', '50', '999'])
})

it('transfers only the first 50 users when all are assignable', async () => {
  fixture.transferred = 0
  directory.clear()
  for (let i = 0; i < 1000; i++) {
    directory.add(i)
  }
  const users = await listAssignableUsersForProject('PROJ')
  expect(users).toHaveLength(50)
  expect(fixture.transferred).toBe(50)
})
