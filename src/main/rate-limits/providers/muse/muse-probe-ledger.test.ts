import { mkdirSync, rmdirSync } from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { completeMuseProbeLedgers, MUSE_PROBE_PENDING_ERROR } from './muse-probe-ledger'
import { readMuseProbeAccountRecord, writeMuseProbeAccountRecord } from './muse-probe-policy'
import { makeTempDir, NOW } from './muse-probe-test-support'
import { resetMuseProbeFailures } from './muse-probe-reset'

it('preserves the newest failure watermark and rejects observations no newer than a pending start', async () => {
  const dir = makeTempDir('muse-ledger-watermark-')
  const pending = {
    inFlightUntilMs: NOW + 60_000,
    lastProbeStartedAtMs: NOW,
    lastProbeCompletedAtMs: null,
    lastProbeSucceededAtMs: null,
    consecutiveFailures: 1,
    lastFailureAtMs: NOW + 10,
    lastError: MUSE_PROBE_PENDING_ERROR
  }
  expect(await writeMuseProbeAccountRecord(dir, 'watermark', pending)).toBe(true)
  expect(await completeMuseProbeLedgers(dir, ['watermark'], NOW + 5, 'failed')).toEqual([])
  expect((await readMuseProbeAccountRecord(dir, 'watermark'))?.lastFailureAtMs).toBe(NOW + 10)

  expect(
    await writeMuseProbeAccountRecord(dir, 'pending', { ...pending, lastFailureAtMs: null })
  ).toBe(true)
  for (const observedAt of [NOW - 1, NOW]) {
    await resetMuseProbeFailures(dir, 'pending', observedAt, () => NOW + 120_000)
    expect((await readMuseProbeAccountRecord(dir, 'pending'))?.consecutiveFailures).toBe(1)
  }
  await resetMuseProbeFailures(dir, 'pending', NOW + 1, () => NOW + 120_000)
  expect((await readMuseProbeAccountRecord(dir, 'pending'))?.consecutiveFailures).toBe(0)
})

it('retries only failed ledger keys without double-counting an already committed failure', async () => {
  const dir = makeTempDir('muse-ledger-partial-')
  const pending = {
    inFlightUntilMs: NOW + 60_000,
    lastProbeStartedAtMs: NOW,
    lastProbeCompletedAtMs: null,
    lastProbeSucceededAtMs: null,
    consecutiveFailures: 1,
    lastFailureAtMs: null,
    lastError: MUSE_PROBE_PENDING_ERROR
  }
  expect(await writeMuseProbeAccountRecord(dir, 'a', pending)).toBe(true)
  const blockedPath = path.join(dir, 'account-b.json')
  mkdirSync(blockedPath)
  const failed = await completeMuseProbeLedgers(dir, ['a', 'b'], NOW + 1, 'failed')
  expect(failed).toEqual(['b'])
  expect((await readMuseProbeAccountRecord(dir, 'a'))?.consecutiveFailures).toBe(1)
  expect(await completeMuseProbeLedgers(dir, ['a'], NOW + 1, 'failed')).toEqual([])
  expect((await readMuseProbeAccountRecord(dir, 'a'))?.consecutiveFailures).toBe(1)
  rmdirSync(blockedPath)
  expect(await writeMuseProbeAccountRecord(dir, 'b', pending)).toBe(true)
  expect(await completeMuseProbeLedgers(dir, failed, NOW + 1, 'failed')).toEqual([])
  expect((await readMuseProbeAccountRecord(dir, 'a'))?.consecutiveFailures).toBe(1)
  expect((await readMuseProbeAccountRecord(dir, 'b'))?.consecutiveFailures).toBe(1)
})
