import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { rememberManagedAgentRelease } from '../../../managed-agent-cli/managed-agent-cli-registry'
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
  it('detects managed release switches, desktop-app fallback replacement, and per-dir shims without looping', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-codex-managed-'))
    cleanups.push(async () => {
      rememberManagedAgentRelease('codex', null)
      await rm(root, { recursive: true, force: true })
    })
    const exeName = process.platform === 'win32' ? 'codex.exe' : 'codex'
    const folderA = join(root, 'agent-runtimes', 'codex', '0.167.0')
    const folderB = join(root, 'agent-runtimes', 'codex', '0.177.4')
    const binA = join(folderA, 'bin', exeName)
    const binB = join(folderB, 'bin', exeName)
    const shimDir = join(root, 'mise', 'shims')
    const shimBin = join(shimDir, exeName)
    const wsPinned = join(root, 'ws-pinned')
    const wsUpgraded = join(root, 'ws-upgraded')
    await Promise.all([
      mkdir(join(folderA, 'bin'), { recursive: true }),
      mkdir(join(folderB, 'bin'), { recursive: true }),
      mkdir(shimDir, { recursive: true }),
      mkdir(wsPinned, { recursive: true }),
      mkdir(wsUpgraded, { recursive: true })
    ])
    await Promise.all([
      writeFile(binA, '#!/bin/sh\n', { mode: 0o755 }),
      writeFile(binB, '#!/bin/sh\n', { mode: 0o755 }),
      writeFile(shimBin, '#!/bin/sh\n', { mode: 0o755 })
    ])

    const tracker = new CodexCliFreshnessTracker({
      now: () => 50_000,
      probeVersion: async (input) => ({
        version: input.cwd === wsUpgraded ? '0.177.4' : '0.167.0'
      })
    })
    rememberManagedAgentRelease('codex', folderA)
    const runningA = await tracker.captureLaunched(
      { command: binA, cwd: wsPinned, codexVersion: '0.167.0' },
      ua('0.167.0'),
      { sessionId: 'managed-a' }
    )
    const appFallbackPath =
      process.platform === 'win32'
        ? 'C:\\Program Files\\WindowsApps\\OpenAI.Codex_1.0.0.0_x64__2p2nqsd0c76g0\\app\\resources\\codex-cli\\bin\\codex.exe'
        : '/Applications/Codex.app/Contents/Resources/codex-cli/bin/codex'
    rememberManagedAgentRelease('codex', null)
    const fallbackSession = await tracker.captureLaunched(
      {
        command: appFallbackPath,
        cwd: wsPinned,
        env: { PATH: '/usr/bin' },
        codexVersion: '0.167.0'
      },
      ua('0.167.0'),
      { sessionId: 'app-fallback' }
    )

    // Publish B while retaining A on disk.
    rememberManagedAgentRelease('codex', folderB)
    tracker.noteManagedRuntimeChanged()
    const runningB = await tracker.captureLaunched(
      { command: binB, cwd: wsUpgraded, codexVersion: '0.177.4' },
      ua('0.177.4'),
      { sessionId: 'managed-b' }
    )
    runningB.versionRecheckDue = true
    const reattachedManaged = await tracker.captureLaunched(
      { command: binB, cwd: wsUpgraded, codexVersion: undefined },
      ua('0.167.0'),
      re('managed-re', 'relay-m1')
    )
    tracker.noteRelayRetired('managed-stuck', 'relay-stuck')
    const stuckManaged = await tracker.captureLaunched(
      { command: binB, cwd: wsUpgraded, codexVersion: undefined },
      ua('0.167.0'),
      re('managed-stuck', 'relay-stuck')
    )

    const initialStuck = await tracker.isOutdated(stuckManaged)
    stuckManaged.versionRecheckDue = true
    const recoveredStuck = await tracker.isOutdated(stuckManaged)

    // Per-directory shim keeps separate per-cwd resolution.
    const shimPinned = await tracker.captureLaunched(
      { command: shimBin, cwd: wsPinned, codexVersion: '0.167.0' },
      ua('0.167.0'),
      { sessionId: 'shim-pinned' }
    )
    const shimUpgraded = await tracker.captureLaunched(
      { command: shimBin, cwd: wsUpgraded, codexVersion: '0.167.0' },
      ua('0.167.0'),
      { sessionId: 'shim-upgraded' }
    )
    tracker.observeCatalogVersion({ command: shimBin, cwd: wsUpgraded }, ua('0.177.4'))

    expect([
      await tracker.isOutdated(runningA),
      await tracker.isOutdated(fallbackSession),
      await tracker.isOutdated(runningB),
      await tracker.isOutdated(reattachedManaged),
      initialStuck,
      recoveredStuck,
      await tracker.isOutdated(shimPinned),
      await tracker.isOutdated(shimUpgraded)
    ]).toEqual([true, true, false, true, false, true, false, true])
  })
})
