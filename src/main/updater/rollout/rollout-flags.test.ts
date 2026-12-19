import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  initializeSharedCodexServerRollout,
  sharedCodexServersEnabled
} from '../../codex/app-server/shared-servers/codex-shared-server-rollout'
import {
  cachedRolloutConfig,
  latestRolloutConfig,
  loadCachedRolloutConfig,
  onRolloutConfigReceived,
  parseRolloutConfig,
  recordRolloutPayload,
  resetRolloutConfigForTests,
  resolveRolloutFlag,
  rolloutBucket
} from './rollout-flags'

const userData = { dir: '/nonexistent' }
const disk = vi.hoisted(() => {
  const state: { stall: Promise<void> | null; writes: number } = { stall: null, writes: 0 }
  return state
})
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    writeFile: async (...args: Parameters<typeof actual.writeFile>) => {
      disk.writes++
      await disk.stall
      return actual.writeFile(...args)
    }
  }
})
vi.mock('../../persistence/loading-store/user-data-path', () => ({
  getCanonicalUserDataPath: () => userData.dir
}))

const flags = (entry: unknown) =>
  parseRolloutConfig({ rollout: { version: 1, flags: { 'mac-menu-bar-helper': entry } } })

it('ignores an oversized rollout cache before parsing it at launch', async () => {
  userData.dir = mkdtempSync(join(tmpdir(), 'rollout-flags-'))
  resetRolloutConfigForTests()
  try {
    writeFileSync(
      join(userData.dir, 'rollout-flags.json'),
      `${' '.repeat(64 * 1024)}{"shared-codex-servers":{"state":"on"}}`
    )
    await loadCachedRolloutConfig()
    expect(cachedRolloutConfig()).toBeNull()
  } finally {
    rmSync(userData.dir, { recursive: true, force: true })
    userData.dir = '/nonexistent'
    resetRolloutConfigForTests()
  }
})

it.runIf(process.platform !== 'win32')(
  'keeps the launch assignment for implicit Codex settings and honors a live opt-out',
  async () => {
    const name = 'shared-codex-servers'
    const installId = 'install'
    const appVersion = '1.4.290'
    expect(resolveRolloutFlag(name, { config: null, appVersion, installId })).toBe(false)
    expect(resolveRolloutFlag(name, { config: null, appVersion: '1.4.290-rc.3', installId })).toBe(
      true
    )
    expect(sharedCodexServersEnabled({ experimentalSharedCodexServers: true })).toBe(true)

    userData.dir = mkdtempSync(join(tmpdir(), 'rollout-flags-'))
    resetRolloutConfigForTests()
    try {
      writeFileSync(
        join(userData.dir, 'rollout-flags.json'),
        JSON.stringify({ [name]: { state: 'on', percent: 100 } })
      )
      await initializeSharedCodexServerRollout(appVersion, installId)
      const legacyDefault = { experimentalSharedCodexServers: false }
      expect(sharedCodexServersEnabled(legacyDefault)).toBe(true)

      await recordRolloutPayload({ rollout: { version: 1, flags: { [name]: { state: 'off' } } } })
      expect(sharedCodexServersEnabled(legacyDefault)).toBe(true)
      expect(
        sharedCodexServersEnabled({ ...legacyDefault, experimentalSharedCodexServersUserSet: true })
      ).toBe(false)
    } finally {
      rmSync(userData.dir, { recursive: true, force: true })
      userData.dir = '/nonexistent'
      resetRolloutConfigForTests()
    }
  }
)

describe('mac-menu-bar-helper rollout', () => {
  it('bakes on only for prerelease builds and lets the kill switch win everywhere', () => {
    const resolve = (config: ReturnType<typeof flags>, appVersion: string) =>
      resolveRolloutFlag('mac-menu-bar-helper', { config, appVersion, installId: 'install' })
    expect(resolve(null, '1.4.290')).toBe(false)
    expect(resolve(null, '1.4.290-rc.3')).toBe(true)
    expect(resolve(flags({ state: 'off' }), '1.4.290-rc.3')).toBe(false)
    expect(resolve(flags({ state: 'on', maxVersion: '1.4.289' }), '1.4.290')).toBe(false)
    expect(resolve(flags({ state: 'on' }), '1.4.290')).toBe(true)
    expect(resolve(flags({ state: 'on', percent: 'all' }), '1.4.290')).toBe(false)
  })

  it('admits a stable percentage by install bucket and never without an install id', () => {
    const config = flags({ state: 'on', percent: 10 })
    const ids = Array.from({ length: 4000 }, (_, i) => `install-${i}`)
    const admitted = ids.filter((installId) =>
      resolveRolloutFlag('mac-menu-bar-helper', { config, appVersion: '1.4.290', installId })
    )
    expect(admitted.length / ids.length).toBeGreaterThan(0.08)
    expect(admitted.length / ids.length).toBeLessThan(0.12)
    expect(admitted.every((id) => rolloutBucket(id, 'mac-menu-bar-helper') < 10)).toBe(true)
    expect(
      resolveRolloutFlag('mac-menu-bar-helper', { config, appVersion: '1.4.290', installId: null })
    ).toBe(false)
  })
})

it('keeps compressed tool-output writes on for stable builds until the kill switch', () => {
  const resolve = (entry: unknown) =>
    resolveRolloutFlag('journal-stored-output-writes', {
      config: parseRolloutConfig({
        rollout: { version: 1, flags: entry ? { 'journal-stored-output-writes': entry } : {} }
      }),
      appVersion: '1.4.290',
      installId: null
    })
  expect(resolve(undefined)).toBe(true)
  expect(resolve({ state: 'on', percent: 0 })).toBe(true)
  expect(resolve({ state: 'off', maxVersion: '1.4.289' })).toBe(true)
  expect(resolve({ state: 'off' })).toBe(false)
})

it('deletes the old chat journal on no build, prerelease included, until the block admits a share', () => {
  const resolve = (entry: unknown, appVersion: string, installId: string | null = 'install') =>
    resolveRolloutFlag('legacy-journal-delete', {
      config: parseRolloutConfig({
        rollout: { version: 1, flags: entry ? { 'legacy-journal-delete': entry } : {} }
      }),
      appVersion,
      installId
    })
  for (const appVersion of ['1.4.290', '1.4.290-hourly.202612010000']) {
    expect(resolve(undefined, appVersion)).toBe(false)
    expect(resolve({ state: 'default' }, appVersion)).toBe(false)
    expect(resolve({ state: 'on', percent: 0 }, appVersion)).toBe(false)
    expect(resolve({ state: 'on', percent: 50 }, appVersion, null)).toBe(false)
    expect(resolve({ state: 'on', percent: 100 }, appVersion)).toBe(true)
    expect(resolve({ state: 'off' }, appVersion)).toBe(false)
  }
})

it('bakes agent-hook-consent off on every channel and buckets cleanly around 5%', () => {
  const resolve = (entry: unknown, appVersion: string, installId: string | null) =>
    resolveRolloutFlag('agent-hook-consent', {
      config: parseRolloutConfig({
        rollout: { version: 1, flags: entry ? { 'agent-hook-consent': entry } : {} }
      }),
      appVersion,
      installId
    })
  expect(rolloutBucket('consent-install-3', 'agent-hook-consent')).toBeLessThan(5)
  expect(rolloutBucket('consent-install-12093', 'agent-hook-consent')).toBe(5)
  expect(rolloutBucket('consent-install-13', 'agent-hook-consent')).toBeGreaterThan(5)
  for (const appVersion of ['1.5.0', '1.5.0-rc.1', '1.5.0-hourly.202612010000']) {
    expect(resolve(undefined, appVersion, 'consent-install-3')).toBe(false)
    expect(resolve({ state: 'default' }, appVersion, 'consent-install-3')).toBe(false)
    expect(resolve({ state: 'off' }, appVersion, 'consent-install-3')).toBe(false)
    expect(resolve({ state: 'on', percent: 0 }, appVersion, 'consent-install-3')).toBe(false)
    expect(resolve({ state: 'on', percent: 5 }, appVersion, 'consent-install-3')).toBe(true)
    expect(resolve({ state: 'on', percent: 5 }, appVersion, 'consent-install-12093')).toBe(false)
    expect(resolve({ state: 'on', percent: 5 }, appVersion, 'consent-install-13')).toBe(false)
    expect(resolve({ state: 'on', percent: 5 }, appVersion, null)).toBe(false)
    expect(resolve({ state: 'on', percent: 100 }, appVersion, null)).toBe(true)
  }
  expect(
    resolve({ state: 'on', percent: 100, minVersion: '1.6.0' }, '1.5.0', 'consent-install-3')
  ).toBe(false)
})

it('keeps a saved kill switch when the next entry is unreadable, and drops it only when removed', () => {
  const off = flags({ state: 'off' })
  const payload = (entry: unknown) => ({
    rollout: { version: 1, flags: entry === undefined ? {} : { 'mac-menu-bar-helper': entry } }
  })
  expect(parseRolloutConfig(payload({ state: 'off', percent: '0' }), off)).toEqual(off)
  expect(parseRolloutConfig(payload(undefined), off)).toEqual({})
  expect(parseRolloutConfig({ id: 'campaign' }, off)).toBeNull()
})

it('saves the newest of two overlapping payloads, so a kill switch is not lost', async () => {
  userData.dir = mkdtempSync(join(tmpdir(), 'rollout-flags-'))
  resetRolloutConfigForTests()
  const payload = (state: string) => ({
    rollout: { version: 1, flags: { 'mac-menu-bar-helper': { state } } }
  })
  try {
    const throwing = {
      get rollout(): never {
        throw new Error('unreadable payload')
      }
    }
    // A save that throws must not stop the ones after it.
    await recordRolloutPayload(throwing)
    await recordRolloutPayload(payload('off'))
    // The newer 'off' matches the saved text while the older 'on' is still being written.
    await Promise.all([recordRolloutPayload(payload('on')), recordRolloutPayload(payload('off'))])
    expect(JSON.parse(readFileSync(join(userData.dir, 'rollout-flags.json'), 'utf8'))).toEqual({
      'mac-menu-bar-helper': { state: 'off' }
    })
  } finally {
    rmSync(userData.dir, { recursive: true, force: true })
    userData.dir = '/nonexistent'
    resetRolloutConfigForTests()
  }
})

it('keeps a received kill switch when its save failed and the next entry is unreadable', async () => {
  // '/nonexistent' fails every save.
  resetRolloutConfigForTests()
  const payload = (entry: unknown) => ({
    rollout: { version: 1, flags: { 'journal-stored-output-writes': entry } }
  })
  await recordRolloutPayload(payload({ state: 'off' }))
  await recordRolloutPayload(payload({ state: 'off', percent: 'invalid' }))
  expect(latestRolloutConfig()).toEqual({ 'journal-stored-output-writes': { state: 'off' } })
  resetRolloutConfigForTests()
})

it('narrows only stable builds with a percentage; prerelease keeps the helper', () => {
  const config = flags({ state: 'on', percent: 0 })
  const resolve = (appVersion: string) =>
    resolveRolloutFlag('mac-menu-bar-helper', { config, appVersion, installId: 'install' })
  expect(resolve('1.4.290')).toBe(false)
  expect(resolve('1.4.290-rc.3')).toBe(true)
})

it('keeps one write in flight and only the newest pending value while the disk stalls', async () => {
  userData.dir = mkdtempSync(join(tmpdir(), 'rollout-flags-'))
  resetRolloutConfigForTests()
  const payload = (state: string, percent?: number) => ({
    rollout: { version: 1, flags: { 'mac-menu-bar-helper': { state, percent } } }
  })
  let release = (): void => {}
  disk.stall = new Promise((resolve) => (release = resolve))
  disk.writes = 0
  try {
    const first = recordRolloutPayload(payload('on', 1))
    await vi.waitFor(() => expect(disk.writes).toBe(1))
    const saves = Array.from({ length: 1000 }, (_, i) =>
      recordRolloutPayload(payload('on', i % 100))
    )
    // An unreadable entry keeps the newest pending one rather than the stalled write's.
    saves.push(recordRolloutPayload(payload('off')), recordRolloutPayload(payload('bogus')))
    expect(disk.writes).toBe(1)
    release()
    await Promise.all([first, ...saves])
    expect(disk.writes).toBe(2)
    expect(JSON.parse(readFileSync(join(userData.dir, 'rollout-flags.json'), 'utf8'))).toEqual({
      'mac-menu-bar-helper': { state: 'off' }
    })
  } finally {
    disk.stall = null
    rmSync(userData.dir, { recursive: true, force: true })
    userData.dir = '/nonexistent'
    resetRolloutConfigForTests()
  }
})

it('applies a block received during a stalled save at once, without waiting for that save', async () => {
  userData.dir = mkdtempSync(join(tmpdir(), 'rollout-flags-'))
  resetRolloutConfigForTests()
  const payload = (state: string) => ({
    rollout: { version: 1, flags: { 'journal-stored-output-writes': { state } } }
  })
  const received: unknown[] = []
  const stop = onRolloutConfigReceived((config) => received.push(config))
  let release = (): void => {}
  disk.stall = new Promise((resolve) => (release = resolve))
  disk.writes = 0
  try {
    const first = recordRolloutPayload(payload('on'))
    await vi.waitFor(() => expect(disk.writes).toBe(1))
    const second = recordRolloutPayload(payload('off'))
    // The first save is still stalled; the kill switch is already in force.
    expect(latestRolloutConfig()).toEqual({ 'journal-stored-output-writes': { state: 'off' } })
    await vi.waitFor(() =>
      expect(received.at(-1)).toEqual({ 'journal-stored-output-writes': { state: 'off' } })
    )
    release()
    await Promise.all([first, second])
    expect(JSON.parse(readFileSync(join(userData.dir, 'rollout-flags.json'), 'utf8'))).toEqual({
      'journal-stored-output-writes': { state: 'off' }
    })
  } finally {
    stop()
    disk.stall = null
    rmSync(userData.dir, { recursive: true, force: true })
    userData.dir = '/nonexistent'
    resetRolloutConfigForTests()
  }
})

it('leaves every listener on the newest block, even when one records a block or throws', async () => {
  resetRolloutConfigForTests()
  const payload = (state: string) => ({
    rollout: { version: 1, flags: { 'journal-stored-output-writes': { state } } }
  })
  const last: Record<string, unknown> = {}
  const stops = [
    onRolloutConfigReceived(() => {
      throw new Error('listener failed')
    }),
    onRolloutConfigReceived((config) => {
      last.a = config
      if (config['journal-stored-output-writes']?.state === 'on') {
        void recordRolloutPayload(payload('off'))
      }
    }),
    onRolloutConfigReceived((config) => (last.b = config))
  ]
  try {
    await recordRolloutPayload(payload('on'))
    await vi.waitFor(() =>
      expect(last).toEqual({
        a: { 'journal-stored-output-writes': { state: 'off' } },
        b: { 'journal-stored-output-writes': { state: 'off' } }
      })
    )
    expect(latestRolloutConfig()).toEqual({ 'journal-stored-output-writes': { state: 'off' } })
  } finally {
    for (const stop of stops) {
      stop()
    }
    resetRolloutConfigForTests()
  }
})

it('delivers blocks recorded together once, as the newest', async () => {
  resetRolloutConfigForTests()
  const payload = (state: string) => ({
    rollout: { version: 1, flags: { 'journal-stored-output-writes': { state } } }
  })
  const seen: unknown[] = []
  const stop = onRolloutConfigReceived((config) => seen.push(config))
  try {
    await recordRolloutPayload(payload('on'))
    seen.length = 0
    const both = [recordRolloutPayload(payload('off')), recordRolloutPayload(payload('on'))]
    await Promise.all(both)
    expect(seen).toEqual([{ 'journal-stored-output-writes': { state: 'on' } }])
  } finally {
    stop()
    resetRolloutConfigForTests()
  }
})
