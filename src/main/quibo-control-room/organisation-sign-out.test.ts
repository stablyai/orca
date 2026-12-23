import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { planOrganisationSignOut } from '../../shared/quibo/organisation-entries'
import { listConfiguredOrgs, readOrgEngineToken } from './org-registry'

let profile: string
let settingsFile: string

beforeEach(() => {
  profile = mkdtempSync(join(tmpdir(), 'quibo-sign-out-'))
  settingsFile = join(profile, 'plugins-data', 'quibo.quibo-factory', 'settings.json')
  mkdirSync(join(settingsFile, '..'), { recursive: true })
  for (const name of ['shared', 'other']) {
    writeFileSync(join(profile, `${name}.token`), `${name}-token`, { mode: 0o600 })
  }
})
afterEach(() => rmSync(profile, { recursive: true, force: true }))

const tokenFile = (name: string): string => join(profile, `${name}.token`)
const ACME = { name: 'Acme Robotics', engineUrl: 'http://127.0.0.1:1001' }
type Saved = { organisations: unknown; engineUrl: unknown; engineTokenFile?: string }

/** Applies the plan the way the plugin settings store does: null deletes the key. */
function signOut(saved: Saved, organisation: typeof ACME): number | undefined {
  const next: Record<string, unknown> = { ...saved }
  const plan = planOrganisationSignOut(saved, organisation)
  for (const { key, value } of plan?.writes ?? []) {
    if (value === null) {
      delete next[key]
    } else {
      next[key] = value
    }
  }
  writeFileSync(settingsFile, JSON.stringify(next))
  return plan?.left
}

it('forgets one organisation and keeps the others, with their tokens and own fields', async () => {
  const globex = {
    name: 'Globex',
    engineUrl: 'http://127.0.0.1:1002',
    engineTokenFile: tokenFile('shared'),
    maxConcurrent: 3,
    note: 'kept'
  }
  const initech = {
    name: 'Initech',
    engineUrl: 'http://127.0.0.1:1003',
    engineTokenFile: tokenFile('other')
  }
  const entries = [{ ...ACME, engineTokenFile: tokenFile('shared') }, globex, initech]
  // The single-engine fields belong to an organisation that stays.
  const single = { engineUrl: initech.engineUrl, engineTokenFile: tokenFile('other') }

  for (const organisations of [entries, JSON.stringify(entries)]) {
    expect(signOut({ organisations, ...single }, ACME)).toBe(2)

    const left = await listConfiguredOrgs(profile)
    expect(left.map(({ name }) => name)).toEqual(['Globex', 'Initech'])
    expect(await Promise.all(left.map((org) => readOrgEngineToken(org.engineTokenFile)))).toEqual([
      'shared-token',
      'other-token'
    ])
    const written = JSON.parse(readFileSync(settingsFile, 'utf8'))
    expect(JSON.parse(written.organisations)).toEqual([globex, initech])
    expect(written).toMatchObject(single)
  }
})

it('does not let the single-engine fields bring the organisation back', async () => {
  const single = { engineUrl: ACME.engineUrl, engineTokenFile: tokenFile('shared') }
  const saved = { organisations: [{ ...ACME, engineTokenFile: tokenFile('shared') }], ...single }

  expect(signOut(saved, ACME)).toBe(0)
  expect(await listConfiguredOrgs(profile)).toEqual([])

  expect(signOut({ organisations: '', ...single }, { ...ACME, name: '127.0.0.1:1001' })).toBe(0)
  expect(await listConfiguredOrgs(profile)).toEqual([])
  expect(readFileSync(tokenFile('shared'), 'utf8')).toBe('shared-token')
})

it('changes nothing for an organisation that is not saved here or a list it cannot read', () => {
  const engineUrl = ''
  const moved = { ...ACME, engineUrl: 'http://127.0.0.1:9999' }
  expect(planOrganisationSignOut({ organisations: [ACME], engineUrl }, moved)).toBeNull()
  const renamed = { ...ACME, name: 'Globex' }
  expect(planOrganisationSignOut({ organisations: [ACME], engineUrl }, renamed)).toBeNull()
  expect(
    planOrganisationSignOut({ organisations: '[{"name": ', engineUrl: ACME.engineUrl }, ACME)
  ).toBeNull()
})
