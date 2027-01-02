import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import {
  DEFAULT_LOCAL_ORCA_PROFILE_ID,
  getOrcaProfileBrowserSessionPartition
} from '#shared/orca-profiles/orca-profiles'
import { BROWSER_SESSION_META_FILE_NAME } from './browser-session-meta-store'
import { ensureManagedBrowserProfile } from './browser-managed-session-profiles'
import { browserSessionRegistry } from './browser-session-registry'

vi.mock('electron', () => ({ session: { fromPartition: () => ({}) } }))
vi.mock('../partition-policies/browser-session-partition-policies', () => ({
  installBrowserSessionPartitionPolicies: async () => {}
}))
vi.mock('../../extensions/profile-sessions/browser-extension-session-loader', () => ({}))
vi.mock('../../cookies/session-restore/browser-session-cookie-restore', () => ({
  trackBrowserSessionCookies: () => {}
}))
vi.mock('../../cookies/session-restore/browser-session-cookie-clear', () => ({
  clearBrowserProfileCookieJar: async () => {}
}))
vi.mock('./browser-profile-owned-stores', () => ({
  forgetBrowserProfileOwnedStores: () => true
}))
vi.mock('./browser-session-profile-retirement', () => ({
  fenceDeletedBrowserSessionProfileSync: () => true,
  retireDeletedBrowserSessionProfile: async () => {}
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
  const owner = { kind: 'worktree', id: 'workspace' } as const
  const first = { ...profile('11111111-1111-1111-1111-111111111111'), owner }
  const second = profile('22222222-2222-2222-2222-222222222222')
  try {
    mkdirSync(path)
    browserSessionRegistry.configureForOrcaProfile({ orcaProfileId, profileDirectory })
    expect(await browserSessionRegistry.initializeBrowserSessionsFromPersistedState()).toBe(false)
    rmSync(path, { recursive: true })
    writeFileSync(path, JSON.stringify({ profiles: [first] }))
    expect(await ensureManagedBrowserProfile(owner, 'Recovered')).toEqual(first)
    expect(JSON.parse(readFileSync(path, 'utf8')).profiles).toEqual([first])
    const creating = browserSessionRegistry.createProfile('isolated', 'New')
    writeFileSync(path, JSON.stringify({ profiles: [first, second] }))
    const created = await creating
    expect(browserSessionRegistry.getProfile(first.id)).toEqual(first)
    expect(browserSessionRegistry.isPartitionDeferred(first.partition)).toBe(true)
    expect(JSON.parse(readFileSync(path, 'utf8')).profiles).toEqual([first, second, created])
  } finally {
    rmSync(profileDirectory, { recursive: true, force: true })
  }
})

it('marks listings incomplete after a failed startup read and recovers once metadata is readable', async () => {
  const profileDirectory = mkdtempSync(join(tmpdir(), 'orca-profile-list-status-'))
  const path = join(profileDirectory, BROWSER_SESSION_META_FILE_NAME)
  const orcaProfileId = DEFAULT_LOCAL_ORCA_PROFILE_ID
  const work = {
    id: '33333333-3333-3333-3333-333333333333',
    partition: getOrcaProfileBrowserSessionPartition(
      orcaProfileId,
      '33333333-3333-3333-3333-333333333333'
    ),
    label: 'Work',
    scope: 'isolated',
    source: null
  }
  const onProfilesChanged = vi.fn()
  const previousListener = browserSessionRegistry.onProfilesChanged
  browserSessionRegistry.onProfilesChanged = onProfilesChanged
  try {
    // Missing metadata file (fresh profile): conservative startup read returns false, listing is complete.
    browserSessionRegistry.configureForOrcaProfile({ orcaProfileId, profileDirectory })
    expect(await browserSessionRegistry.initializeBrowserSessionsFromPersistedState()).toBe(false)
    expect(await browserSessionRegistry.listProfilesWithStatus()).toEqual({
      profiles: [expect.objectContaining({ id: 'default' })],
      complete: true
    })

    // Unreadable metadata file at startup: listing stays incomplete until disk becomes readable.
    mkdirSync(path)
    browserSessionRegistry.configureForOrcaProfile({ orcaProfileId, profileDirectory })
    expect(await browserSessionRegistry.initializeBrowserSessionsFromPersistedState()).toBe(false)
    expect(await browserSessionRegistry.listProfilesWithStatus()).toEqual({
      profiles: [expect.objectContaining({ id: 'default' })],
      complete: false
    })
    expect(onProfilesChanged).not.toHaveBeenCalled()

    // Once the lock/read error clears, listing re-reads metadata and restores profiles + default.
    rmSync(path, { recursive: true })
    writeFileSync(path, JSON.stringify({ profiles: [work], defaultProfileId: work.id }))
    const recovered = await browserSessionRegistry.listProfilesWithStatus()
    expect(recovered.complete).toBe(true)
    expect(recovered.profiles.map((p) => p.id)).toEqual(['default', work.id])
    expect(browserSessionRegistry.getDefaultProfileId()).toBe(work.id)
    expect(onProfilesChanged).toHaveBeenCalledTimes(1)

    // Subsequent calls hit the fast path without firing extra change notifications.
    expect((await browserSessionRegistry.listProfilesWithStatus()).complete).toBe(true)
    expect(onProfilesChanged).toHaveBeenCalledTimes(1)

    // Recovering to an empty profile list still notifies because completeness flipped false -> true.
    rmSync(path, { force: true })
    mkdirSync(path)
    browserSessionRegistry.configureForOrcaProfile({ orcaProfileId, profileDirectory })
    expect(await browserSessionRegistry.initializeBrowserSessionsFromPersistedState()).toBe(false)
    rmSync(path, { recursive: true })
    writeFileSync(path, JSON.stringify({ profiles: [] }))
    expect((await browserSessionRegistry.listProfilesWithStatus()).complete).toBe(true)
    expect(onProfilesChanged).toHaveBeenCalledTimes(2)
  } finally {
    browserSessionRegistry.onProfilesChanged = previousListener
    rmSync(profileDirectory, { recursive: true, force: true })
  }
})
