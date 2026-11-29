import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import desktopIdentity from '../../../../src/shared/app-lifecycle/identity/product-identity.json' with { type: 'json' }
import packageJson from '../../../../package.json' with { type: 'json' }
import {
  getAppDataDir,
  getSharedDevUserDataPath,
  getWorktreeDevProfilesRoot,
  getWorktreeDevUserDataPath,
  resolveDevProfile
} from './dev-instance-isolation.mjs'
import { getDefaultSeedSource, profileHasState } from '../profile-seeding/dev-profile-seed.mjs'

const root = mkdtempSync(path.join(tmpdir(), 'kairo-profile-isolation-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

describe('Kairo desktop identity', () => {
  it('publishes the Studio Saelix product identity that packaging reads', () => {
    expect(desktopIdentity).toMatchObject({
      productName: 'Kairo',
      publisher: 'Studio Saelix',
      applicationId: 'io.saelix.kairo',
      repository: 'Studio-Saelix/kairo',
      development: {
        applicationName: 'Kairo Dev',
        applicationId: 'io.saelix.kairo.dev',
        sharedProfileDirectoryName: 'kairo-dev',
        worktreeProfilesDirectoryName: 'kairo-dev-wt'
      }
    })
    expect(packageJson.productName).toBe(desktopIdentity.productName)
    expect(packageJson.author).toBe(desktopIdentity.publisher)
    expect(packageJson.repository.url).toBe(
      `git+https://github.com/${desktopIdentity.repository}.git`
    )
    expect(packageJson.homepage).toBe(`https://github.com/${desktopIdentity.repository}`)
  })
})

describe('development profile isolation', () => {
  const platforms = [
    ['linux', { HOME: '/home/ada', XDG_CONFIG_HOME: '/home/ada/.config' }],
    ['darwin', { HOME: '/Users/ada' }],
    ['win32', { APPDATA: 'C:\\Users\\ada\\AppData\\Roaming' }]
  ]

  it.each(platforms)('keeps %s dev profiles out of Orca profile directories', (platform, env) => {
    const shared = getSharedDevUserDataPath(env, platform)
    const worktree = getWorktreeDevUserDataPath('instance-key', env, platform)

    expect(path.dirname(shared)).toBe(getAppDataDir(env, platform))
    expect(path.basename(shared)).toBe(desktopIdentity.development.sharedProfileDirectoryName)
    expect(path.dirname(worktree)).toBe(getWorktreeDevProfilesRoot(env, platform))
    expect(path.basename(path.dirname(worktree))).toBe(
      desktopIdentity.development.worktreeProfilesDirectoryName
    )
    for (const profilePath of [shared, worktree]) {
      expect(profilePath).not.toMatch(/orca-dev/)
      expect(profilePath.split(/[\\/]/)).not.toContain('orca')
    }
  })

  it('keeps explicit profile overrides and the shared/worktree modes', () => {
    const linuxEnv = { HOME: '/home/ada' }

    expect(
      resolveDevProfile({
        repoRoot: '/src/kairo',
        env: { ...linuxEnv, ORCA_DEV_USER_DATA_PATH: '/tmp/kairo-repro' },
        platform: 'linux'
      })
    ).toEqual({ kind: 'custom', userDataPath: '/tmp/kairo-repro' })

    expect(
      resolveDevProfile({
        repoRoot: '/src/kairo',
        env: linuxEnv,
        mode: 'shared',
        platform: 'linux'
      }).userDataPath
    ).toBe(getSharedDevUserDataPath(linuxEnv, 'linux'))

    expect(
      resolveDevProfile({
        repoRoot: '/src/kairo',
        instanceKey: 'instance-key',
        env: linuxEnv,
        mode: 'worktree',
        platform: 'linux'
      }).userDataPath
    ).toBe(getWorktreeDevUserDataPath('instance-key', linuxEnv, 'linux'))
  })
})

describe('dev profile seeding', () => {
  it('never falls back to an existing Orca profile', () => {
    const appData = path.join(root, 'app-data')
    const env = { HOME: root, XDG_CONFIG_HOME: appData }
    const orcaProfile = path.join(appData, 'orca')
    mkdirSync(orcaProfile, { recursive: true })
    writeFileSync(path.join(orcaProfile, 'orca-data.json'), '{"schemaVersion":1}')

    expect(profileHasState(orcaProfile)).toBe(true)
    expect(getDefaultSeedSource(env, 'linux')).toBeNull()

    const kairoDevProfile = path.join(
      appData,
      desktopIdentity.development.sharedProfileDirectoryName
    )
    mkdirSync(kairoDevProfile, { recursive: true })
    writeFileSync(path.join(kairoDevProfile, 'orca-data.json'), '{"schemaVersion":1}')

    expect(getDefaultSeedSource(env, 'linux')).toBe(kairoDevProfile)
  })
})
