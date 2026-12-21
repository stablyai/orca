// Perf contract (#56053): switch-on action trace (~1,900 workspaces) showed scheduleCodexHookReconcile ->
// reconcilePass reading and parsing ~/.codex/config.toml on every new terminal (~19-20 ms of main).
// Guards the settled-home skip and single-snapshot TOML scan so repeat terminals do 0 parses while
// external edits still trigger repair.
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import type * as Os from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as CodexHookHashLookup from '../../trust/hooks/codex-hook-hash-lookup'
import type * as HookTrustBlocks from '../../trust/toml/config-toml-hook-trust-blocks'
import type { CodexHookAnswer } from '../../trust/hooks/codex-hook-trust-derivation'

const testState = vi.hoisted(() => ({
  homeDir: '',
  codexMissing: false,
  hashes: {
    session_start: 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    stop: 'sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
  } as const
}))

const scanHookTrustBlocksSpy = vi.hoisted(() => vi.fn())

const answer = vi.hoisted(
  () => (): CodexHookAnswer =>
    testState.codexMissing
      ? { kind: 'pending', failure: 'Codex CLI not found', codexMissing: true }
      : { kind: 'hashes', codexVersion: '0.158.0', hashes: testState.hashes }
)

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof Os>()
  return { ...actual, homedir: () => testState.homeDir || actual.homedir() }
})

vi.mock('../../trust/hooks/codex-hook-hash-lookup', async (importOriginal) => {
  const actual = await importOriginal<typeof CodexHookHashLookup>()
  return {
    ...actual,
    startCodexHookHashLookup: vi.fn(),
    resolveAppCodexPath: vi.fn(async () => '/usr/local/bin/codex'),
    resolveCodexHookAnswer: vi.fn(async () => answer()),
    readKnownCodexHookAnswerAsync: vi.fn(async () => answer())
  }
})

vi.mock('../../trust/toml/config-toml-hook-trust-blocks', async (importOriginal) => {
  const actual = await importOriginal<typeof HookTrustBlocks>()
  return {
    ...actual,
    findAllHookTrustBlocks: (...args: Parameters<typeof actual.findAllHookTrustBlocks>) => {
      scanHookTrustBlocksSpy(...args)
      return actual.findAllHookTrustBlocks(...args)
    }
  }
})

import {
  _internals as reconcileInternals,
  scheduleCodexHookReconcile,
  startCodexHooks
} from './codex-hook-reconcile'

let rootDir: string
let previousUserDataPath: string | undefined

function buildLargeConfigToml(workspaceCount: number): string {
  const lines = ['model = "gpt-5"', '']
  for (let i = 0; i < workspaceCount; i += 1) {
    lines.push(`[projects."/Users/dev/orca/workspaces/repo-${i % 20}/workspace-${i}"]`)
    lines.push('trust_level = "trusted"')
    lines.push('')
  }
  return lines.join('\n')
}

beforeEach(() => {
  rootDir = mkdtempSync(join(tmpdir(), 'orca-codex-hook-perf-'))
  testState.homeDir = rootDir
  mkdirSync(join(rootDir, '.codex'), { recursive: true })
  previousUserDataPath = process.env.ORCA_USER_DATA_PATH
  process.env.ORCA_USER_DATA_PATH = join(rootDir, 'user-data')
  reconcileInternals.resetForTesting()
  scanHookTrustBlocksSpy.mockClear()
  testState.codexMissing = false
})

afterEach(() => {
  reconcileInternals.resetForTesting()
  testState.homeDir = ''
  if (previousUserDataPath === undefined) {
    delete process.env.ORCA_USER_DATA_PATH
  } else {
    process.env.ORCA_USER_DATA_PATH = previousUserDataPath
  }
  rmSync(rootDir, { recursive: true, force: true })
})

describe('codex real-home hook reconciliation per new terminal', () => {
  it('parses config.toml at startup and after external edits, not on every new terminal', async () => {
    const tomlPath = join(rootDir, '.codex', 'config.toml')
    writeFileSync(tomlPath, buildLargeConfigToml(1900), 'utf-8')

    startCodexHooks({
      pathReady: Promise.resolve(),
      startAfter: Promise.resolve(),
      isEnabled: () => true,
      resolveLaunchHome: () => null
    })
    await reconcileInternals.settledForTesting()

    // Initial install scans during check, approval upsert, post-write stale check, and verification pass.
    const scansAfterStartupInstall = scanHookTrustBlocksSpy.mock.calls.length
    expect(scansAfterStartupInstall).toBe(4)
    expect(readFileSync(tomlPath, 'utf-8')).toContain(testState.hashes.stop)

    // Opening 20 new terminals with unchanged files must perform 0 additional TOML scans.
    for (let i = 0; i < 20; i += 1) {
      scheduleCodexHookReconcile()
      await reconcileInternals.settledForTesting()
    }
    expect(scanHookTrustBlocksSpy).toHaveBeenCalledTimes(4)

    // External user edit removing the installed approvals triggers one repair + verification pass.
    writeFileSync(tomlPath, buildLargeConfigToml(1900), 'utf-8')
    scheduleCodexHookReconcile()
    await reconcileInternals.settledForTesting()

    expect(readFileSync(tomlPath, 'utf-8')).toContain(testState.hashes.stop)
    expect(scanHookTrustBlocksSpy).toHaveBeenCalledTimes(8)

    // Subsequent 10 new terminals after repair again perform 0 additional TOML scans.
    for (let i = 0; i < 10; i += 1) {
      scheduleCodexHookReconcile()
      await reconcileInternals.settledForTesting()
    }
    expect(scanHookTrustBlocksSpy).toHaveBeenCalledTimes(8)
  })

  it('reports a startup pass without a Codex CLI as no work, so startup reads no Codex status after it', async () => {
    testState.codexMissing = true
    const start = {
      pathReady: Promise.resolve(),
      startAfter: Promise.resolve(),
      isEnabled: () => true,
      resolveLaunchHome: () => null
    }
    await expect(startCodexHooks(start)).resolves.toEqual({ worked: false })
    expect(scanHookTrustBlocksSpy).toHaveBeenCalledTimes(0)
    testState.codexMissing = false
    await expect(startCodexHooks(start)).resolves.toEqual({ worked: true })
  })

  it('reports a pass for an unresolved Codex home as no work, so startup reads no Codex status after it', async () => {
    const unresolved = startCodexHooks({
      pathReady: Promise.resolve(),
      startAfter: Promise.resolve(),
      isEnabled: () => true,
      resolveLaunchHome: () => {
        throw new Error('account home unknown')
      }
    })
    await expect(unresolved).resolves.toEqual({ worked: false })
    expect(scanHookTrustBlocksSpy).toHaveBeenCalledTimes(0)
  })

  it('uses a single TOML scan on an already-installed home and 0 scans on repeat terminals', async () => {
    const tomlPath = join(rootDir, '.codex', 'config.toml')
    writeFileSync(tomlPath, buildLargeConfigToml(1900), 'utf-8')

    startCodexHooks({
      pathReady: Promise.resolve(),
      startAfter: Promise.resolve(),
      isEnabled: () => true,
      resolveLaunchHome: () => null
    })
    await reconcileInternals.settledForTesting()

    // Simulate a returning app launch against the already-installed files by advancing mtime.
    const future = new Date(statSync(tomlPath).mtimeMs + 60_000)
    utimesSync(tomlPath, future, future)
    scanHookTrustBlocksSpy.mockClear()

    scheduleCodexHookReconcile()
    await reconcileInternals.settledForTesting()
    expect(scanHookTrustBlocksSpy).toHaveBeenCalledTimes(1)

    for (let i = 0; i < 20; i += 1) {
      scheduleCodexHookReconcile()
      await reconcileInternals.settledForTesting()
    }
    expect(scanHookTrustBlocksSpy).toHaveBeenCalledTimes(1)
  })
})
