import { expect, it } from 'vitest'
import type { QuiboProjectSummary } from '../../../../shared/quibo/control-room-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { buildOrgApps, type QuiboOrgAppsReading } from './quibo-org-apps'
import { SNAPSHOT } from './quibo-shell.test-fixture'

function repo(id: string, displayName: string, remoteUrl?: string, remoteName = 'origin'): Repo {
  return {
    id,
    displayName,
    path: `/work/${id}`,
    badgeColor: '',
    addedAt: 0,
    ...(remoteUrl ? { gitRemoteIdentity: { canonicalKey: '', remoteName, remoteUrl } } : {})
  }
}

const project = (
  name: string,
  location?: { remote?: string; path?: string }
): QuiboProjectSummary => ({
  id: `project-${name}`,
  name,
  branch: null,
  liveSessions: 0,
  ...(location && { repo: { remote: location.remote ?? null, path: location.path ?? null } })
})

const reading = (
  name: string,
  projects: QuiboProjectSummary[],
  unread: string[] | undefined = []
): QuiboOrgAppsReading => ({ name, state: 'ready', snapshot: { ...SNAPSHOT, projects, unread } })

function build(readings: QuiboOrgAppsReading[], repos: Repo[], live = true) {
  const worktreesByRepo = Object.fromEntries(
    repos.map(({ id }) => [
      id,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only these fields are read
      [{ id: `${id}::main`, repoId: id, path: `/work/${id}`, branch: 'main' } as Worktree]
    ])
  )
  const sessions = repos.map(({ id }) => ({ id: `${id}::main`, hostId: 'local' as const, live }))
  return buildOrgApps(readings, { repos, worktreesByRepo, waitingSlugs: new Set(), sessions })
}

const opened = (readings: QuiboOrgAppsReading[], repos: Repo[]) =>
  build(readings, repos).apps.map(({ name, repoId, liveSessions }) => [name, repoId, liveSessions])

it("never shows another organisation's repository", () => {
  const repos = [
    repo('globex-web', 'web', 'git@github.com:globex/web.git'),
    repo('globex-docs', 'docs', 'https://github.com/globex/docs')
  ]
  expect(
    opened([reading('Studio', [project('web', { remote: 'github.com/acme/web' })])], repos)
  ).toEqual([['web', null, 0]])
  expect(opened([reading('Studio', [])], repos)).toEqual([])

  // The same name with the organisation's own remote or folder wins over a name alone.
  const own = repo('acme-web', 'storefront', 'git@github.com:Acme/web.git')
  expect(
    opened(
      [reading('Studio', [project('web', { remote: 'github.com/acme/web' })])],
      [...repos, own]
    )
  ).toEqual([['web', 'acme-web', 1]])
  expect(
    opened(
      [reading('Studio', [project('web', { path: '/work/plain/' })])],
      [repo('other', 'web'), repo('plain', 'web')]
    )
  ).toEqual([['web', 'plain', 1]])
})

it('goes by name when a remote is missing, or is only the upstream of a fork', () => {
  const byName = [['web', 'web', 1]]
  const known = project('web', { remote: 'github.com/acme/web' })
  expect(opened([reading('Studio', [known])], [repo('web', 'Web')])).toEqual(byName)
  expect(
    opened(
      [reading('Studio', [project('web')])],
      [repo('web', 'web', 'git@github.com:acme/web.git')]
    )
  ).toEqual(byName)
  expect(
    opened(
      [reading('Studio', [known])],
      [repo('web', 'web', 'git@github.com:original/web.git', 'upstream')]
    )
  ).toEqual(byName)
})

it('lists a project of several computers once, but keeps same-name projects apart', () => {
  const apps = build(
    [
      reading('Studio', [project('web', { remote: 'github.com/acme/web' }), project('api')]),
      reading('Mini', [
        project('website', { remote: 'github.com/acme/web' }),
        project('API', { remote: 'github.com/acme/api' }),
        project('web', { remote: 'github.com/acme-labs/web' })
      ])
    ],
    []
  ).apps
  expect(apps.map(({ name, location }) => [name, location])).toEqual([
    ['web', 'github.com/acme/web'],
    ['api', 'github.com/acme/api'],
    ['web', 'github.com/acme-labs/web']
  ])
  expect(new Set(apps.map(({ id }) => id)).size).toBe(3)
})

it('does not count an open workspace without a running terminal as live', () => {
  const [app] = build([reading('Studio', [project('web')])], [repo('web', 'web')], false).apps
  expect([app?.liveSessions, app?.worktreeId]).toEqual([0, 'web::main'])
})

it('names the computers whose projects could not be read', () => {
  const older: QuiboOrgAppsReading = {
    name: 'Older',
    state: 'ready',
    snapshot: { ...SNAPSHOT, projects: [], unread: undefined }
  }
  const off: QuiboOrgAppsReading = { name: 'Off', state: 'offline', snapshot: null }
  expect(
    build([reading('Studio', []), reading('Mini', [], ['projects']), older, off], []).unread
  ).toEqual(['Mini', 'Older', 'Off'])
})
