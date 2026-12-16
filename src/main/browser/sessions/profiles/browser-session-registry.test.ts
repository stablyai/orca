import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import {
  DEFAULT_LOCAL_ORCA_PROFILE_ID,
  getOrcaProfileBrowserSessionPartition
} from '../../../../shared/orca-profiles/orca-profiles'
import { BROWSER_SESSION_META_FILE_NAME } from './browser-session-meta-store'
import { browserSessionRegistry } from './browser-session-registry'

vi.mock('electron', () => ({ session: { fromPartition: () => ({}) } }))
vi.mock('../partition-policies/browser-session-partition-policies', () => ({
  installBrowserSessionPartitionPolicies: async () => {}
}))
vi.mock('../../extensions/profile-sessions/browser-extension-session-loader', () => ({}))
vi.mock('../../cookies/session-restore/browser-session-cookie-restore', () => ({
  trackBrowserSessionCookies: () => {}
}))
vi.mock('../proxy/browser-session-proxy', () => ({}))
vi.mock('../../../network/proxy-settings', () => ({}))
vi.mock('../requests/browser-session-request-gate', () => ({}))

it('merges a new profile with recovered metadata and preserves concurrent additions', async () => {
  const profileDirectory = mkdtempSync(join(tmpdir(), 'orca-profile-recovery-'))
  const path = join(profileDirectory, BROWSER_SESSION_META_FILE_NAME)
  const orcaProfileId = DEFAULT_LOCAL_ORCA_PROFILE_ID
  const profile = (id: string) => ({
    id,
    partition: getOrcaProfileBrowserSessionPartition(orcaProfileId, id),
    label: 'Existing',
    scope: 'isolated',
    source: null
  })
  const first = profile('11111111-1111-1111-1111-111111111111')
  const second = profile('22222222-2222-2222-2222-222222222222')
  try {
    mkdirSync(path)
    browserSessionRegistry.configureForOrcaProfile({ orcaProfileId, profileDirectory })
    expect(browserSessionRegistry.initializeBrowserSessionsFromPersistedState()).toBe(false)
    rmSync(path, { recursive: true })
    writeFileSync(path, JSON.stringify({ profiles: [first] }))
    const creating = browserSessionRegistry.createProfile('isolated', 'New')
    writeFileSync(path, JSON.stringify({ profiles: [first, second] }))
    const created = await creating
    expect(browserSessionRegistry.getProfile(first.id)).toEqual(first)
    expect(JSON.parse(readFileSync(path, 'utf8')).profiles).toEqual([first, second, created])
  } finally {
    rmSync(profileDirectory, { recursive: true, force: true })
  }
})

it('requires a complete validated profile list for a copy after failed startup hydration', () => {
  const profileDirectory = mkdtempSync(join(tmpdir(), 'orca-copy-profiles-'))
  const path = join(profileDirectory, BROWSER_SESSION_META_FILE_NAME)
  const orcaProfileId = DEFAULT_LOCAL_ORCA_PROFILE_ID
  const id = '11111111-1111-1111-1111-111111111111'
  const profile = {
    id,
    partition: getOrcaProfileBrowserSessionPartition(orcaProfileId, id),
    label: 'Work',
    scope: 'isolated',
    source: null
  }
  try {
    writeFileSync(path, '{')
    browserSessionRegistry.configureForOrcaProfile({ orcaProfileId, profileDirectory })
    expect(() => browserSessionRegistry.reloadProfilesForCookieCopy()).toThrow()
    writeFileSync(path, JSON.stringify({ profiles: [profile, { id: 'unknown' }] }))
    expect(() => browserSessionRegistry.reloadProfilesForCookieCopy()).toThrow(
      'browser_session_profiles_invalid'
    )
    writeFileSync(path, JSON.stringify({ profiles: [profile] }))
    expect(browserSessionRegistry.reloadProfilesForCookieCopy().map((entry) => entry.id)).toEqual([
      'default',
      id
    ])
    expect(browserSessionRegistry.profileIdForPartition(profile.partition)).toBe(id)
  } finally {
    rmSync(profileDirectory, { recursive: true, force: true })
  }
})
