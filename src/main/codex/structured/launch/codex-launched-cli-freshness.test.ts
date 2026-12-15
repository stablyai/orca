import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseCodexInitializeVersion } from './codex-cli-freshness-probes'
import { CodexCliFreshnessTracker } from './codex-launched-cli-freshness'
import {
  chat,
  fakeCodex,
  launch as sharedLaunch
} from '../../app-server/shared-servers/codex-shared-server-pool-fixture'

const cleanups: (() => Promise<void>)[] = []
afterEach(() => Promise.all(cleanups.splice(0).map((fn) => fn())))
const ua = (version: string) => ({ userAgent: `orca_desktop/${version} (Windows 11; x86_64)` })
const re = (sessionId: string, relayId: string) => ({ sessionId, reattached: true, relayId })
async function makeHarness(initialDisk: string | null) {
  const dir = await mkdtemp(join(tmpdir(), 'orca-codex-freshness-'))
  cleanups.push(() => rm(dir, { recursive: true, force: true }))
  const bin = join(dir, process.platform === 'win32' ? 'codex.cmd' : 'codex')
  await writeFile(bin, '#!/usr/bin/env node\n', { mode: 0o755 })
  const state = { now: 10_000, disk: initialDisk, probes: 0 }
  const tracker = new CodexCliFreshnessTracker({
    now: () => state.now,
    probeVersion: async () => ({ version: state.disk, raw: ((state.probes += 1), state.disk) })
  })
  const cap = (
    codexVersion: string | undefined,
    init: unknown,
    opts?: Parameters<CodexCliFreshnessTracker['captureLaunched']>[2]
  ) => tracker.captureLaunched({ command: bin, cwd: dir, codexVersion }, init, opts)
  return { dir, bin, state, tracker, cap }
}
describe('CodexCliFreshnessTracker', () => {
  it('parses initialize versions, detects stale reattached relays, and recovers missing-preamble relays once', async () => {
    expect(
      [
        ua('0.177.4'),
        { userAgent: 'codex/v0.177.4-beta.1' },
        {},
        { userAgent: 'codex/not-a-version' }
      ].map(parseCodexInitializeVersion)
    ).toEqual(['0.177.4', '0.177.4-beta.1', null, null])
    const { dir, bin, state, tracker, cap } = await makeHarness('0.177.4')
    tracker.observeCatalogVersion({ command: bin, cwd: dir }, ua('0.177.4'))
    const stale = await cap('0.177.4', ua('0.167.0'), re('s1', 'r1'))
    const missing = await cap('0.177.4', {}, re('s2', 'r2'))
    const initial = [
      await tracker.isOutdated(stale),
      await tracker.isOutdated(missing),
      state.probes
    ]
    missing.versionRecheckDue = true
    const afterNotFound = [await tracker.isOutdated(missing), await tracker.isOutdated(missing)]
    const replaced = await cap('0.177.4', ua('0.177.4'), { sessionId: 's2' })
    replaced.versionRecheckDue = true
    const beforeUpgrade = await tracker.isOutdated(replaced)
    state.disk = '0.178.0'
    replaced.versionRecheckDue = true
    expect([initial, afterNotFound, beforeUpgrade, await tracker.isOutdated(replaced)]).toEqual([
      [true, false, 0],
      [true, true],
      false,
      true
    ])
  })
  it('never loops or spuriously restarts on downgrades, per-dir shims, distinct installs, stuck relays, or pre-attach gaps', async () => {
    const { dir, bin, state, tracker, cap } = await makeHarness('0.167.0')
    tracker.observeCatalogVersion({ command: bin, cwd: dir }, ua('0.177.4'))
    const fresh = await cap('0.167.0', ua('0.167.0'), { sessionId: 's-pinned' })
    const reattached = await cap('0.167.0', ua('0.167.0'), re('s-pinned-r', 'r-pinned'))
    tracker.observeCatalogVersion({ command: bin, cwd: dir }, ua('0.177.4'))
    tracker.observeCatalogVersion({ command: '/other/custom/codex' }, ua('0.180.0'))
    tracker.noteRelayRetired('s-stuck', 'r-stuck')
    const same = await cap('0.177.4', ua('0.167.0'), re('s-stuck', 'r-stuck'))
    const pinned = [
      await tracker.isOutdated(fresh),
      await tracker.isOutdated(reattached),
      await tracker.isOutdated(same),
      state.probes
    ]
    const checkFour = async (entry: Awaited<ReturnType<typeof cap>>) => {
      for (let i = 0; i < 4; i += 1, state.now += 2_500) {
        expect(await tracker.isOutdated(entry)).toBe(false)
      }
    }
    await checkFour(await cap(undefined, ua('0.167.0'), { reattached: true }))
    const afterPinnedGap = state.probes
    state.disk = null
    const failingGap = await cap(undefined, ua('0.167.0'), { reattached: true })
    tracker.noteCliUpdateFinished()
    await checkFour(failingGap)
    expect([pinned, afterPinnedGap, state.probes]).toEqual([[false, false, false, 0], 1, 3])
  })
  it('latches outdated state, dedupes fleet probes, bounds retries, and drains shared servers', async () => {
    const { state, tracker, cap } = await makeHarness(null)
    const sessions = await Promise.all(
      Array.from({ length: 20 }, (_, i) => cap('0.167.0', ua('0.167.0'), { sessionId: `f-${i}` }))
    )
    tracker.noteCliUpdateFinished()
    expect(await Promise.all(sessions.map((s) => tracker.isOutdated(s)))).toEqual(
      Array(20).fill(false)
    )
    expect([await tracker.isOutdated(sessions[0]!), state.probes]).toEqual([false, 1])
    state.now += 2_500
    state.disk = '0.177.4'
    expect(await Promise.all(sessions.map((s) => tracker.isOutdated(s)))).toEqual(
      Array(20).fill(true)
    )
    state.now += 10_000
    for (let i = 0; i < 10; i += 1) {
      expect(await tracker.isOutdated(sessions[0]!)).toBe(true)
    }
    expect(state.probes).toBe(2)
    const bounded = await cap('0.167.0', ua('0.167.0'))
    tracker.noteCliUpdateFinished()
    for (const nextVer of [null, null, '0.177.4']) {
      state.disk = nextVer
      expect(await tracker.isOutdated(bounded)).toBe(false)
      state.now += 2_500
    }
    const fake = fakeCodex()
    const open = (sessionId: string) =>
      fake.pool.open(sharedLaunch(), chat().handlers, { sessionId, skillRoots: [] })
    const [first, second] = await Promise.all([open('chat-1'), open('chat-2')])
    first.markOutdated?.()
    const third = await open('chat-3')
    expect(fake.servers).toHaveLength(2)
    await Promise.all([first.close(), second.close(), third.close()])
  })
})
