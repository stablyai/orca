import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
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

// Turkish hosts pair I with ı and İ with i; a default-locale sort would serve clients of any
// language a different team order per host.
const TURKISH_I_NAMES = ['ırak', 'iraq', 'İstiklal', 'Ideal']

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

  // The check above inherits this process's locale, which an English development or CI machine
  // shares with the pin. Run the same case in a child Node with a Turkish default locale, its
  // fetch layer stubbed through the CommonJS loader the module resolves with.
  it('keeps the pinned order in a child process with a Turkish default locale', () => {
    const script = `
      import Module from 'node:module'
      const stubs = {
        '../accounts/linear-account-client': {
          getClients: async () => [{ workspace: { id: 'org-1', organizationName: 'Org' } }],
          isAuthError: () => false
        },
        '../accounts/linear-token-store': { getCredentialError: () => null },
        './linear-team-pages': {
          fetchAllTeamLabels: async () => [],
          fetchAllTeamMembers: async () => [],
          fetchAllTeamsForWorkspace: async () =>
            ${JSON.stringify(TURKISH_I_NAMES)}.map((name, at) => ({
              id: \`team-\${at}\`,
              name,
              key: name.slice(0, 3).toUpperCase()
            })),
          fetchAllTeamStates: async () => []
        },
        '../requests/linear-request-concurrency': { acquire: async () => {}, release: () => {} }
      }
      const original = Module._load
      Module._load = function (request, parent, isMain) {
        for (const [suffix, stub] of Object.entries(stubs)) {
          if (request.endsWith(suffix)) {
            return stub
          }
        }
        return original.call(this, request, parent, isMain)
      }
      const { listTeams } = await import(${JSON.stringify(
        pathToFileURL(new URL('./linear-team-queries.ts', import.meta.url).pathname).href
      )})
      process.stdout.write((await listTeams()).map((team) => team.name).join('\\n'))
    `
    // Node, not this process: the test runtime's default locale cannot be overridden from env.
    const run = spawnSync('node', ['--import', 'tsx', '--input-type=module', '--eval', script], {
      cwd: new URL('../../../../', import.meta.url).pathname,
      env: { ...process.env, LC_ALL: 'tr_TR.UTF-8', LANG: 'tr_TR.UTF-8' },
      encoding: 'utf8'
    })
    if (run.status !== 0) {
      console.log('child stderr:', run.stderr?.slice(0, 500))
    }
    expect(run.status).toBe(0)
    expect(run.stdout.split('\n')).toEqual(
      [...TURKISH_I_NAMES].sort((a, b) => a.localeCompare(b, 'en'))
    )
  })
})
