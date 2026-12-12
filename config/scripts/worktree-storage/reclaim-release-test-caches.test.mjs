import { lstat, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { CHECKOUT_FORMAT } from '../../../tests/e2e/cross-version-wire/release-checkouts/release-checkout-publication.ts'
import { reclaimReleaseTestCaches } from './reclaim-release-test-caches.mjs'

const roots = []
afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

const OLD_COMMIT = '75ea50273328d9bd5465170d10a098711d61b5a4'
const RECENT_COMMIT = '9dd8812384db85d0b4ede2d1e37f9d73bdb4ea8c'

async function seedStampedCheckout(dir, commit, format, ageDays) {
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'checkout-stamp.json'), JSON.stringify({ commit, format }, null, 2))
  await writeFile(join(dir, 'payload.txt'), 'release-checkout-bytes')
  const mtime = new Date(Date.now() - ageDays * 24 * 60 * 60 * 1000)
  await utimes(dir, mtime, mtime)
}

it('reclaims legacy pre-format release-source entries and removes empty superseded format directories', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-release-reclaim-'))
  roots.push(root)
  const commonDirectory = join(root, 'common')
  const shared = join(commonDirectory, 'orca-cache', 'release-source')

  const legacyFormat = Math.max(1, CHECKOUT_FORMAT - 2)
  const legacyDir = join(shared, OLD_COMMIT, `${OLD_COMMIT}-format-${legacyFormat}`)
  await seedStampedCheckout(legacyDir, OLD_COMMIT, legacyFormat, 45)

  const recentLegacyDir = join(shared, RECENT_COMMIT, `${RECENT_COMMIT}-format-${legacyFormat}`)
  await seedStampedCheckout(recentLegacyDir, RECENT_COMMIT, legacyFormat, 5)

  const supersededFormatDir = join(shared, `format-${CHECKOUT_FORMAT - 1}`)
  const supersededSeedDir = join(supersededFormatDir, OLD_COMMIT)
  await seedStampedCheckout(supersededSeedDir, OLD_COMMIT, CHECKOUT_FORMAT - 1, 45)

  const emptySupersededDir = join(shared, `format-${Math.max(1, CHECKOUT_FORMAT - 3)}`)
  await mkdir(emptySupersededDir, { recursive: true })

  const currentFormatDir = join(shared, `format-${CHECKOUT_FORMAT}`)
  await mkdir(currentFormatDir, { recursive: true })

  const targets = { commonDirectory, worktrees: [] }
  const preview = await reclaimReleaseTestCaches({
    targets,
    apply: false,
    testsStopped: true,
    report: () => {}
  })
  expect(preview.entries).toBe(2)
  expect(await readFile(join(legacyDir, 'payload.txt'), 'utf8')).toBe('release-checkout-bytes')

  const applied = await reclaimReleaseTestCaches({
    targets,
    apply: true,
    testsStopped: true,
    report: () => {}
  })
  expect(applied.entries).toBe(2)
  await expect(lstat(join(shared, OLD_COMMIT))).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(lstat(supersededFormatDir)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(lstat(emptySupersededDir)).rejects.toMatchObject({ code: 'ENOENT' })
  expect((await lstat(recentLegacyDir)).isDirectory()).toBe(true)
  expect((await lstat(currentFormatDir)).isDirectory()).toBe(true)
})

it('preserves legacy release-source entries whose checkout stamp is missing or mismatched', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-release-reclaim-invalid-'))
  roots.push(root)
  const commonDirectory = join(root, 'common')
  const shared = join(commonDirectory, 'orca-cache', 'release-source')
  const legacyFormat = Math.max(1, CHECKOUT_FORMAT - 2)
  const badDir = join(shared, OLD_COMMIT, `${OLD_COMMIT}-format-${legacyFormat}`)
  await mkdir(badDir, { recursive: true })
  await writeFile(join(badDir, 'user.txt'), 'keep me')
  const mtime = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000)
  await utimes(badDir, mtime, mtime)

  const applied = await reclaimReleaseTestCaches({
    targets: { commonDirectory, worktrees: [] },
    apply: true,
    testsStopped: true,
    report: () => {}
  })
  expect(applied.entries).toBe(0)
  expect(await readFile(join(badDir, 'user.txt'), 'utf8')).toBe('keep me')
})
