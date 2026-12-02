import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as NodeFs from 'node:fs'
import type * as NodeFsPromises from 'node:fs/promises'
import type * as CodexSettingsPromotion from '../../configuration/settings/config-settings-promotion'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Model denials across all filesystem APIs so fallback reads cannot hide a missing guard.
const denials = vi.hoisted(() => {
  const state = {
    paths: new Set<string>(),
    readOnlyPaths: new Set<string>(),
    deny(path: string): void {
      state.paths.add(path)
    },
    reset(): void {
      state.paths.clear()
      state.readOnlyPaths.clear()
    },
    denyReads(path: string): void {
      state.readOnlyPaths.add(path)
    },
    has(target: unknown): boolean {
      return typeof target === 'string' && state.paths.has(target)
    },
    fail(target: string, syscall: string): never {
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

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  const guard = (original: (...args: never[]) => unknown, syscall: string): unknown => {
    const wrapped = (...args: unknown[]): unknown => {
      const target = args[0]
      if (
        typeof target === 'string' &&
        (denials.has(target) ||
          ((syscall === 'read' || syscall === 'copy') && denials.readOnlyPaths.has(target)))
      ) {
        denials.fail(target, syscall)
      }
      return callReal(original, args)
    }
    return Object.assign(wrapped, original)
  }
  const patched: Record<string, unknown> = {
    ...actual,
    readFileSync: guard(actual.readFileSync, 'read'),
    cpSync: guard(actual.cpSync, 'copy'),
    statSync: guard(actual.statSync, 'stat'),
    lstatSync: guard(actual.lstatSync, 'lstat'),
    openSync: guard(actual.openSync, 'open'),
    existsSync: Object.assign(
      (...args: unknown[]): boolean =>
        denials.has(args[0]) ? false : callReal(actual.existsSync, args) === true,
      actual.existsSync
    )
  }
  return { ...patched, default: patched }
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFsPromises>()
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      if (denials.has(args[0])) {
        denials.fail(String(args[0]), 'open')
      }
      return actual.open(...args)
    },
    readFile: async (...args: Parameters<typeof actual.readFile>) => {
      if (denials.has(args[0])) {
        denials.fail(String(args[0]), 'read')
      }
      return actual.readFile(...args)
    }
  }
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

const { syncSystemConfigIntoLegacySharedCodexHome, syncSystemConfigIntoManagedCodexHome } =
  await import('../../configuration/settings/codex-config-mirror')
const { promoteCodexRuntimeSettingsToSystem, snapshotCodexRuntimeSettingsBaseline } =
  await import('../../configuration/settings/config-settings-promotion')
const { syncCodexGlobalInstructionsIntoManagedHome } =
  await import('../../configuration/homes/codex-home-paths')
const { markCopiedResource } =
  await import('../../configuration/homes/codex-managed-home-resource-copy-marker')
const { snapshotCodexRuntimeHookTrustProvenance } = await import('./hook-trust-promotion')

let fakeHomeDir: string
let userDataDir: string
let previousUserDataPath: string | undefined

const systemHome = (): string => join(fakeHomeDir, '.codex')
const systemConfigPath = (): string => join(systemHome(), 'config.toml')
const runtimeHome = (): string => join(userDataDir, 'codex-runtime-home', 'home')
const runtimeConfigPath = (): string => join(runtimeHome(), 'config.toml')

beforeEach(() => {
  denials.reset()
  fakeHomeDir = realFs.mkdtempSync(join(tmpdir(), 'orca-sta4737-home-'))
  userDataDir = realFs.mkdtempSync(join(tmpdir(), 'orca-sta4737-data-'))
  previousUserDataPath = process.env.ORCA_USER_DATA_PATH
  process.env.ORCA_USER_DATA_PATH = userDataDir
  homedirMock.mockReturnValue(fakeHomeDir)
  getPathMock.mockImplementation((name: string) => {
    if (name === 'userData') {
      return userDataDir
    }
    throw new Error(`unexpected app.getPath(${name})`)
  })
  realFs.mkdirSync(systemHome(), { recursive: true })
  realFs.mkdirSync(runtimeHome(), { recursive: true })
})

afterEach(() => {
  denials.reset()
  realFs.rmSync(fakeHomeDir, { recursive: true, force: true })
  realFs.rmSync(userDataDir, { recursive: true, force: true })
  if (previousUserDataPath === undefined) {
    delete process.env.ORCA_USER_DATA_PATH
  } else {
    process.env.ORCA_USER_DATA_PATH = previousUserDataPath
  }
  vi.clearAllMocks()
})

describe('STA-4737 the config mirror must not overwrite a runtime config it could not read', () => {
  const SYSTEM_CONFIG = 'model = "system-model"\n'
  const RUNTIME_CONFIG = 'model = "user-picked"\n\n[mcp_servers.local]\ncommand = "run-me"\n'

  // Without a baseline, promotion skips the read, leaving the mirror responsible for refusal.
  it('leaves a denied runtime config exactly as it found it', async () => {
    realFs.writeFileSync(systemConfigPath(), SYSTEM_CONFIG, 'utf-8')
    realFs.writeFileSync(runtimeConfigPath(), RUNTIME_CONFIG, 'utf-8')
    denials.deny(runtimeConfigPath())

    await syncSystemConfigIntoManagedCodexHome()

    expect(realFs.readFileSync(runtimeConfigPath(), 'utf-8')).toBe(RUNTIME_CONFIG)
  })

  // Isolate the mirror guard from promotion, which can also refuse the denied read.
  it('refuses its own write when the runtime config is denied after promotion succeeded', async () => {
    realFs.writeFileSync(systemConfigPath(), SYSTEM_CONFIG, 'utf-8')
    realFs.writeFileSync(runtimeConfigPath(), RUNTIME_CONFIG, 'utf-8')

    vi.resetModules()
    vi.doMock('../../configuration/settings/config-settings-promotion', async (importOriginal) => {
      const actual = await importOriginal<typeof CodexSettingsPromotion>()
      return {
        ...actual,
        // Simulate a successful promotion read before the file becomes unreadable.
        promoteCodexRuntimeSettingsToSystem: () => ({
          conflicts: new Map(),
          runtimeValuesToPreserve: new Map()
        })
      }
    })
    try {
      const mirror = await import('../../configuration/settings/codex-config-mirror')
      denials.deny(runtimeConfigPath())
      await mirror.syncSystemConfigIntoManagedCodexHome()
      expect(realFs.readFileSync(runtimeConfigPath(), 'utf-8')).toBe(RUNTIME_CONFIG)
    } finally {
      vi.doUnmock('../../configuration/settings/config-settings-promotion')
      vi.resetModules()
    }
  })

  it('refuses the retained-pane mirror when its runtime config is denied', async () => {
    realFs.writeFileSync(systemConfigPath(), SYSTEM_CONFIG, 'utf-8')
    realFs.writeFileSync(runtimeConfigPath(), RUNTIME_CONFIG, 'utf-8')
    denials.deny(runtimeConfigPath())

    await expect(
      syncSystemConfigIntoLegacySharedCodexHome({
        runtimeHomePath: runtimeHome(),
        systemHomePath: systemHome()
      })
    ).rejects.toThrow('EPERM')
    expect(realFs.readFileSync(runtimeConfigPath(), 'utf-8')).toBe(RUNTIME_CONFIG)
  })
})

describe('STA-4737 promotion must not rebuild a system config it could not read', () => {
  async function seedPromotableRuntimeChange(): Promise<void> {
    realFs.writeFileSync(systemConfigPath(), 'model = "old-model"\n', 'utf-8')
    realFs.writeFileSync(runtimeConfigPath(), 'model = "old-model"\n', 'utf-8')
    await snapshotCodexRuntimeSettingsBaseline(runtimeHome())
    realFs.writeFileSync(runtimeConfigPath(), 'model = "new-model"\n', 'utf-8')
  }

  it('leaves a denied system config exactly as it found it', async () => {
    await seedPromotableRuntimeChange()
    const before = realFs.readFileSync(systemConfigPath(), 'utf-8')
    denials.deny(systemConfigPath())

    await expect(
      promoteCodexRuntimeSettingsToSystem({
        runtimeHomePath: runtimeHome(),
        systemHomePath: systemHome()
      })
    ).resolves.toBeNull()

    expect(realFs.readFileSync(systemConfigPath(), 'utf-8')).toBe(before)
  })
})

it('preserves the original hook trust provenance when its snapshot cannot be read', () => {
  const provenancePath = join(runtimeHome(), '.orca-hook-trust-provenance.json')
  const recorded = JSON.stringify({
    version: 1,
    entries: { 'orca-hooks:stop:0:0': { trustedHash: 'sha256:orca', enabled: true } }
  })
  realFs.writeFileSync(runtimeConfigPath(), 'model = "m"\n', 'utf-8')
  realFs.writeFileSync(provenancePath, recorded, 'utf-8')
  denials.deny(provenancePath)

  expect(snapshotCodexRuntimeHookTrustProvenance(runtimeHome())).toBe(false)
  expect(realFs.readFileSync(provenancePath, 'utf-8')).toBe(recorded)
})

describe('STA-4737 the resource sync must not delete a mirror whose source it could not read', () => {
  const AGENTS_ENTRY = 'AGENTS.md'
  const MIRRORED = '# instructions Orca copied for the distro\n'

  function seedOwnedMirrorCopy(): { sourcePath: string; targetPath: string } {
    const sourcePath = join(systemHome(), AGENTS_ENTRY)
    const targetPath = join(runtimeHome(), AGENTS_ENTRY)
    realFs.writeFileSync(sourcePath, MIRRORED, 'utf-8')
    realFs.writeFileSync(targetPath, MIRRORED, 'utf-8')
    markCopiedResource(runtimeHome(), AGENTS_ENTRY, sourcePath)
    return { sourcePath, targetPath }
  }

  it('keeps the mirrored copy when the source is denied', () => {
    const { sourcePath, targetPath } = seedOwnedMirrorCopy()
    denials.deny(sourcePath)

    syncCodexGlobalInstructionsIntoManagedHome({
      systemHomePath: systemHome(),
      managedHomePath: runtimeHome()
    })

    expect(realFs.existsSync(targetPath)).toBe(true)
    expect(realFs.readFileSync(targetPath, 'utf-8')).toBe(MIRRORED)
  })

  it('keeps the mirrored copy when the source becomes unreadable after stat', () => {
    const { sourcePath, targetPath } = seedOwnedMirrorCopy()
    // Windows sharing violations can allow stat while denying content reads.
    denials.denyReads(sourcePath)

    syncCodexGlobalInstructionsIntoManagedHome({
      systemHomePath: systemHome(),
      managedHomePath: runtimeHome()
    })

    expect(realFs.readFileSync(targetPath, 'utf-8')).toBe(MIRRORED)
  })

  it('keeps an unreadable owned target instead of refreshing it', () => {
    const { sourcePath, targetPath } = seedOwnedMirrorCopy()
    realFs.writeFileSync(sourcePath, '# updated system instructions\n', 'utf-8')
    denials.deny(targetPath)

    syncCodexGlobalInstructionsIntoManagedHome({
      systemHomePath: systemHome(),
      managedHomePath: runtimeHome()
    })

    expect(realFs.readFileSync(targetPath, 'utf-8')).toBe(MIRRORED)
  })
})
