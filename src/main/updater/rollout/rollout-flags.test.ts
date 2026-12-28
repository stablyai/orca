import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import {
  latestRolloutConfig,
  parseRolloutConfig,
  recordRolloutPayload,
  resetRolloutConfigForTests,
  resolveRolloutFlag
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
