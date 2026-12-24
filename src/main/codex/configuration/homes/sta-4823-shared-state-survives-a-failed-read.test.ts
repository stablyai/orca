import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as NodeFs from 'node:fs'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { syncSystemConfigIntoManagedCodexHome } from '../settings/codex-config-mirror'
import { listStaleCodexPanes } from './codex-stale-pane-accounts'
import { syncSystemCodexResourcesIntoManagedHome } from './codex-home-paths'
import { readCopiedResourceSourcePath } from './codex-managed-home-resource-copy-marker'
import type { CodexTrustEntry } from '../../trust/toml/config-toml-trust'
import { createCodexAccountSettings } from '../../../codex-accounts/account-management/codex-account-settings-fixture'

const denials = vi.hoisted(() => {
  const state = {
    paths: new Set<string>(),
    readOnlyPaths: new Set<string>(),
    existenceDeniedPaths: new Set<string>(),
    deny(path: string): void {
      state.paths.add(path)
    },
    /** Model permission denial: metadata and existence probes succeed while content reads fail. */
    denyReads(path: string): void {
      state.readOnlyPaths.add(path)
    },
    /** Model transient UNC/WSL failure: existsSync reports false before a later write succeeds. */
    denyExistence(path: string): void {
      state.existenceDeniedPaths.add(path)
    },
    release(path: string): void {
      state.paths.delete(path)
      state.readOnlyPaths.delete(path)
      state.existenceDeniedPaths.delete(path)
    },
    reset(): void {
      state.paths.clear()
      state.readOnlyPaths.clear()
      state.existenceDeniedPaths.clear()
    },
    check(target: unknown, syscall: string, readOnly = false): void {
      if (typeof target !== 'string') {
        return
      }
      const readDenied =
        readOnly && (state.readOnlyPaths.has(target) || state.existenceDeniedPaths.has(target))
      if (!state.paths.has(target) && !readDenied) {
        return
      }
      const error: NodeJS.ErrnoException = new Error(
        `EPERM: operation not permitted, ${syscall} '${target}'`
      )
      error.code = 'EPERM'
      error.errno = -4048
      error.syscall = syscall
      error.path = target
      throw error
    }
  }
  return state
})

type ForwardedFsCall = (...args: unknown[]) => unknown
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: forwards the caller's own arguments unchanged to the real node:fs function.
const callReal = (fn: unknown, args: unknown[]): unknown => (fn as ForwardedFsCall)(...args)

// Apply denials across filesystem APIs so fallback reads cannot bypass the simulated failure.
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  const guard = (original: (...args: never[]) => unknown, syscall: string): unknown => {
    const wrapped = (...args: unknown[]): unknown => {
      denials.check(args[0], syscall)
      return callReal(original, args)
    }
    return Object.assign(wrapped, original)
  }
  const patched: Record<string, unknown> = {
    ...actual,
    cpSync: (...args: Parameters<typeof actual.cpSync>) => {
      denials.check(args[0], 'copyfile', true)
      actual.cpSync(...args)
    },
    readFileSync: Object.assign((...args: unknown[]): unknown => {
      denials.check(args[0], 'read', true)
      return callReal(actual.readFileSync, args)
    }, actual.readFileSync),
    // Deny openSync reads used by bounded readers while allowing atomic replacement writes.
    openSync: Object.assign((...args: unknown[]): unknown => {
      const flags = args[1]
      const isRead = flags === undefined || (typeof flags === 'string' && flags.startsWith('r'))
      if (isRead) {
        denials.check(args[0], 'open', true)
      }
      return callReal(actual.openSync, args)
    }, actual.openSync),
    statSync: guard(actual.statSync, 'stat'),
    lstatSync: guard(actual.lstatSync, 'lstat'),
    existsSync: Object.assign(
      (...args: unknown[]): boolean =>
        typeof args[0] === 'string' &&
        (denials.paths.has(args[0]) || denials.existenceDeniedPaths.has(args[0]))
          ? false
          : callReal(actual.existsSync, args) === true,
      actual.existsSync
    )
  }
  return { ...patched, default: patched }
})

const { getPathMock, homedirMock } = vi.hoisted(() => ({
  getPathMock: vi.fn<(name: string) => string>(),
  homedirMock: vi.fn<() => string>()
}))

vi.mock('electron', () => ({ app: { getPath: getPathMock } }))

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof NodeOs>('node:os')
  return { ...actual, homedir: homedirMock }
})

const realFs = await vi.importActual<typeof NodeFs>('node:fs')

const { upsertHookTrustEntries, upsertProjectTrustLevel } =
  await import('../../trust/toml/config-toml-trust')
const { writeCodexTrustGrantLedgerHome, getCodexTrustGrantLedgerPath } =
  await import('../../trust/grants/codex-trust-grant-ledger')
await import('../../../agent-hooks/installation/configuration/hooks-json-read')
const { MAX_AGENT_STATE_FILE_BYTES } = await import('../agent-state-file-reader')
const { observeCodexSettingsBaseline } = await import('../settings/config-settings-baseline')
const { snapshotCodexRuntimeSettingsBaseline } =
  await import('../settings/config-settings-promotion')
await import('../settings/config-sync-stall')
const paneRegistry = await import('./codex-pane-account-registry')

let fakeHomeDir: string
let userDataDir: string
let runtimeHomePath: string
let previousUserDataPath: string | undefined

const systemHome = (): string => join(fakeHomeDir, '.codex')
const baselinePath = (): string => join(runtimeHomePath, '.orca-config-settings-baseline.json')

beforeEach(() => {
  denials.reset()
  fakeHomeDir = realFs.mkdtempSync(join(tmpdir(), 'orca-sta4823-home-'))
  userDataDir = realFs.mkdtempSync(join(tmpdir(), 'orca-sta4823-data-'))
  runtimeHomePath = join(userDataDir, 'codex-runtime-home', 'home')
  previousUserDataPath = process.env.ORCA_USER_DATA_PATH
  process.env.ORCA_USER_DATA_PATH = userDataDir
  homedirMock.mockReturnValue(fakeHomeDir)
  getPathMock.mockImplementation((name: string) => {
    if (name === 'userData') {
      return userDataDir
    }
    throw new Error(`unexpected app.getPath(${name})`)
  })
  realFs.mkdirSync(runtimeHomePath, { recursive: true })
  realFs.mkdirSync(systemHome(), { recursive: true })
  paneRegistry._internals.resetCache()
})

afterEach(() => {
  denials.reset()
  paneRegistry._internals.resetCache()
  realFs.rmSync(fakeHomeDir, { recursive: true, force: true })
  realFs.rmSync(userDataDir, { recursive: true, force: true })
  if (previousUserDataPath === undefined) {
    delete process.env.ORCA_USER_DATA_PATH
  } else {
    process.env.ORCA_USER_DATA_PATH = previousUserDataPath
  }
  vi.clearAllMocks()
})

it('keeps the previous instructions and owner until the new home is readable', () => {
  const previous = join(fakeHomeDir, 'previous')
  const next = join(fakeHomeDir, 'next')
  const target = join(runtimeHomePath, 'AGENTS.md')
  realFs.mkdirSync(previous)
  realFs.mkdirSync(next)
  realFs.writeFileSync(join(previous, 'AGENTS.md'), 'original')
  realFs.writeFileSync(join(next, 'AGENTS.md'), 'replacement')
  try {
    vi.stubEnv('ORCA_CODEX_HOME', undefined)
    vi.stubEnv('CODEX_HOME', previous)
    syncSystemCodexResourcesIntoManagedHome(runtimeHomePath)
    vi.stubEnv('CODEX_HOME', next)
    denials.denyReads(join(next, 'AGENTS.md'))
    syncSystemCodexResourcesIntoManagedHome(runtimeHomePath)
    expect(realFs.readFileSync(target, 'utf8')).toBe('original')
    expect(readCopiedResourceSourcePath(runtimeHomePath, 'AGENTS.md')).toBe(
      join(previous, 'AGENTS.md')
    )

    denials.release(join(next, 'AGENTS.md'))
    syncSystemCodexResourcesIntoManagedHome(runtimeHomePath)
    expect(realFs.readFileSync(target, 'utf8')).toBe('replacement')
    expect(readCopiedResourceSourcePath(runtimeHomePath, 'AGENTS.md')).toBe(join(next, 'AGENTS.md'))
  } finally {
    vi.unstubAllEnvs()
  }
})

describe('STA-4823 — an unreadable config.toml must not become a trust-only stub', () => {
  const USER_CONFIG = [
    'model = "gpt-5.1-codex-max"',
    'model_provider = "openai"',
    '',
    '# my notes',
    '[mcp_servers.local]',
    'command = "run-me"',
    ''
  ].join('\n')
  const ENTRY = [
    {
      sourcePath: '/tmp/hooks.json',
      eventLabel: 'stop',
      groupIndex: 0,
      handlerIndex: 0,
      command: 'orca hook',
      trustedHash: 'sha256:x',
      enabled: true
    }
  ] satisfies readonly CodexTrustEntry[]

  it('refuses hook and project trust writes when the existing config is unreadable', () => {
    const configPath = join(runtimeHomePath, 'config.toml')
    realFs.writeFileSync(configPath, USER_CONFIG, 'utf-8')
    denials.denyExistence(configPath)

    expect(() => upsertHookTrustEntries(configPath, ENTRY)).toThrow('EPERM')

    expect(realFs.readFileSync(configPath, 'utf-8')).toBe(USER_CONFIG)
    expect(() => upsertProjectTrustLevel(configPath, '/tmp/project', 'trusted')).toThrow('EPERM')
    expect(realFs.readFileSync(configPath, 'utf-8')).toBe(USER_CONFIG)
  })
})

describe('STA-4823 — an unreadable trust-grant ledger must not be rewritten from empty', () => {
  const OTHER_HOME = '/some/other/managed/home'

  function seedLedgerWithAnotherHome(): string {
    const ledgerPath = getCodexTrustGrantLedgerPath()
    writeCodexTrustGrantLedgerHome(
      OTHER_HOME,
      { binary: null, entries: { 'a:b': { signature: 'sig-other', trustedHash: 'sha256:other' } } },
      ledgerPath
    )
    return ledgerPath
  }

  it('skips the write instead of dropping every other home', () => {
    const ledgerPath = seedLedgerWithAnotherHome()
    const before = realFs.readFileSync(ledgerPath, 'utf-8')
    denials.denyReads(ledgerPath)

    writeCodexTrustGrantLedgerHome(
      runtimeHomePath,
      { binary: null, entries: { 'c:d': { signature: 'sig-mine', trustedHash: 'sha256:mine' } } },
      ledgerPath
    )

    expect(realFs.readFileSync(ledgerPath, 'utf-8')).toBe(before)
  })
})

describe('STA-4823 — an unreadable settings baseline must stall the mirror', () => {
  function seedBaseline(): string {
    realFs.writeFileSync(
      baselinePath(),
      `${JSON.stringify({ version: 2, settings: { model: 'old-model' } })}\n`,
      'utf-8'
    )
    return realFs.readFileSync(baselinePath(), 'utf-8')
  }

  it('preserves the pending runtime edit until the baseline can be read', () => {
    const before = seedBaseline()
    const runtimeConfigPath = join(runtimeHomePath, 'config.toml')
    realFs.writeFileSync(runtimeConfigPath, 'model = "edited-in-codex"\n', 'utf-8')
    realFs.writeFileSync(join(systemHome(), 'config.toml'), 'model = "old-model"\n', 'utf-8')
    denials.denyReads(baselinePath())

    syncSystemConfigIntoManagedCodexHome({ runtimeHomePath, systemHomePath: systemHome() })

    expect(realFs.readFileSync(runtimeConfigPath, 'utf-8')).toContain('edited-in-codex')
    expect(realFs.readFileSync(baselinePath(), 'utf-8')).toBe(before)
  })

  it('does not replace a baseline after an indeterminate existence probe', () => {
    const before = seedBaseline()
    realFs.writeFileSync(join(runtimeHomePath, 'config.toml'), 'model = "edited"\n', 'utf-8')
    denials.denyExistence(baselinePath())

    snapshotCodexRuntimeSettingsBaseline(runtimeHomePath)

    expect(realFs.readFileSync(baselinePath(), 'utf-8')).toBe(before)
  })

  it('rebuilds an oversized baseline previously produced from a bounded runtime config', () => {
    const escapedValue = '\\'.repeat(MAX_AGENT_STATE_FILE_BYTES / 2 + 64)
    const oversizedRuntimeConfig = `model = "${escapedValue}"\n`
    expect(Buffer.byteLength(oversizedRuntimeConfig)).toBeLessThan(MAX_AGENT_STATE_FILE_BYTES)
    realFs.writeFileSync(join(runtimeHomePath, 'config.toml'), oversizedRuntimeConfig, 'utf-8')

    snapshotCodexRuntimeSettingsBaseline(runtimeHomePath)
    expect(realFs.statSync(baselinePath()).size).toBeGreaterThan(MAX_AGENT_STATE_FILE_BYTES)
    expect(observeCodexSettingsBaseline(runtimeHomePath)).toEqual({ kind: 'absent' })

    realFs.writeFileSync(join(runtimeHomePath, 'config.toml'), 'model = "recovered"\n', 'utf-8')
    snapshotCodexRuntimeSettingsBaseline(runtimeHomePath)

    expect(realFs.statSync(baselinePath()).size).toBeLessThan(MAX_AGENT_STATE_FILE_BYTES)
    expect(JSON.parse(realFs.readFileSync(baselinePath(), 'utf-8'))).toMatchObject({
      settings: { model: '"recovered"' }
    })
  })
})

describe('STA-4823 — an unreadable pane registry must not erase every attribution', () => {
  const PANE = 'pty-1'
  const OTHER_PANE = 'pty-2'
  const registryPath = (): string => join(userDataDir, 'codex-pane-accounts.json')

  function seedTwoAttributedPanes(): void {
    paneRegistry.recordCodexPaneAccount(PANE, {
      selectionKey: 'host',
      accountId: 'account-1',
      homeRoute: 'account-home'
    })
    paneRegistry.recordCodexPaneAccount(OTHER_PANE, {
      selectionKey: 'host',
      accountId: 'account-2',
      homeRoute: 'account-home'
    })
    paneRegistry._internals.resetCache()
  }

  it('reports unreadable attribution and preserves records for the queued spawn retry', () => {
    seedTwoAttributedPanes()
    const before = realFs.readFileSync(registryPath(), 'utf-8')
    denials.denyReads(registryPath())

    expect(paneRegistry.getCodexPaneAccount(PANE)).toBeNull()
    expect(() =>
      listStaleCodexPanes({
        ptyIds: [PANE],
        settings: createCodexAccountSettings(fakeHomeDir, {
          activeCodexManagedAccountId: 'account-2'
        })
      })
    ).toThrow('registry could not be read')

    paneRegistry.recordCodexPaneAccount('pty-3', {
      selectionKey: 'host',
      accountId: 'account-3',
      homeRoute: 'account-home'
    })

    expect(realFs.readFileSync(registryPath(), 'utf-8')).toBe(before)

    denials.release(registryPath())
    expect(paneRegistry.getCodexPaneAccount(PANE)).toMatchObject({ accountId: 'account-1' })
    expect(paneRegistry.getCodexPaneAccount('pty-3')).toMatchObject({ accountId: 'account-3' })
    paneRegistry._internals.resetCache()
    expect(paneRegistry.getCodexPaneAccount(OTHER_PANE)).toMatchObject({ accountId: 'account-2' })
    expect(paneRegistry.getCodexPaneAccount('pty-3')).toMatchObject({ accountId: 'account-3' })
  })
})
