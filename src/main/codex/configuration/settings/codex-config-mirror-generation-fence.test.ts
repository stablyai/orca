import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync
} from 'node:fs'
import type * as NodeFs from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { getCodexSettingsBaselinePath } from './config-settings-baseline'
import { syncSystemConfigIntoManagedCodexHome } from './codex-config-mirror'
import { snapshotCodexRuntimeSettingsBaseline } from './config-settings-promotion'

const hooks = vi.hoisted(
  (): {
    onOpen: ((path: string) => void) | undefined
    onWrite: ((path: string) => void) | undefined
  } => ({ onOpen: undefined, onWrite: undefined })
)

vi.mock('electron', () => ({ app: {} }))
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  return {
    ...actual,
    openSync(...args: Parameters<typeof actual.openSync>) {
      hooks.onOpen?.(String(args[0]))
      return actual.openSync(...args)
    },
    writeFileSync(...args: Parameters<typeof actual.writeFileSync>) {
      hooks.onWrite?.(String(args[0]))
      return actual.writeFileSync(...args)
    }
  }
})

const realFs = await vi.importActual<typeof NodeFs>('node:fs')

afterEach(() => {
  hooks.onOpen = undefined
  hooks.onWrite = undefined
})

it('refuses to mirror over an existing runtime config edited between promotion and mirror reads', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-mirror-fence-')))
  try {
    const runtimeHomePath = join(root, 'managed')
    const systemHomePath = join(root, 'system')
    const runtimeConfig = join(runtimeHomePath, 'config.toml')
    const systemConfig = join(systemHomePath, 'config.toml')
    const homes = { runtimeHomePath, systemHomePath, guestHome: true }
    mkdirSync(runtimeHomePath)
    mkdirSync(systemHomePath)
    realFs.writeFileSync(runtimeConfig, 'model = "original"\n')
    realFs.writeFileSync(systemConfig, 'model = "original"\n')
    expect(snapshotCodexRuntimeSettingsBaseline(runtimeHomePath, { systemHomePath })).toBe(true)
    const baselinePath = getCodexSettingsBaselinePath(runtimeHomePath)
    const baselineBefore = readFileSync(baselinePath, 'utf-8')
    // System adds a setting so mirror will write; without the generation fence, mirror overwrites tab-newer with original.
    realFs.writeFileSync(systemConfig, 'model = "original"\nreview_model = "system-added"\n')

    let runtimeOpens = 0
    hooks.onOpen = (path) => {
      if (path === runtimeConfig) {
        runtimeOpens += 1
        // 1st open is promotion's read; 2nd open is mirror's read. Save a newer runtime edit right between them.
        if (runtimeOpens === 2) {
          hooks.onOpen = undefined
          realFs.writeFileSync(runtimeConfig, 'model = "tab-newer"\n')
        }
      }
    }

    expect(syncSystemConfigIntoManagedCodexHome(homes)).toBe(false)
    const afterSuperseded = readFileSync(runtimeConfig, 'utf-8')
    expect(afterSuperseded).toContain('model = "tab-newer"')
    expect(afterSuperseded).not.toContain('model = "original"')
    expect(readFileSync(baselinePath, 'utf-8')).toBe(baselineBefore)

    // The next pass promotes tab-newer to system and mirrors system-added into runtime.
    expect(syncSystemConfigIntoManagedCodexHome(homes)).toBe(true)
    expect(readFileSync(systemConfig, 'utf-8')).toContain('model = "tab-newer"')
    expect(readFileSync(runtimeConfig, 'utf-8')).toContain('model = "tab-newer"')
    expect(readFileSync(runtimeConfig, 'utf-8')).toContain('review_model = "system-added"')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('refuses to overwrite a runtime config created between promotion absent read and mirror read', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-mirror-fence-create-')))
  try {
    const runtimeHomePath = join(root, 'managed')
    const systemHomePath = join(root, 'system')
    const runtimeConfig = join(runtimeHomePath, 'config.toml')
    const systemConfig = join(systemHomePath, 'config.toml')
    const homes = { runtimeHomePath, systemHomePath, guestHome: true }
    mkdirSync(runtimeHomePath)
    mkdirSync(systemHomePath)
    realFs.writeFileSync(systemConfig, 'model = "system-old"\n')

    let runtimeOpens = 0
    hooks.onOpen = (path) => {
      if (path === runtimeConfig) {
        runtimeOpens += 1
        if (runtimeOpens === 2) {
          hooks.onOpen = undefined
          realFs.writeFileSync(runtimeConfig, 'model = "created-concurrently"\n')
        }
      }
    }

    expect(syncSystemConfigIntoManagedCodexHome(homes)).toBe(false)
    const afterSuperseded = readFileSync(runtimeConfig, 'utf-8')
    expect(afterSuperseded).toContain('model = "created-concurrently"')
    expect(afterSuperseded).not.toContain('system-old')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('retries promotion when system config symlink retargets before atomic publish', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-promotion-retarget-')))
  try {
    const runtimeHomePath = join(root, 'managed')
    const systemHomePath = join(root, 'system')
    const runtimeConfig = join(runtimeHomePath, 'config.toml')
    const systemConfigLink = join(systemHomePath, 'config.toml')
    const targetA = join(root, 'target-a.toml')
    const targetB = join(root, 'target-b.toml')
    mkdirSync(runtimeHomePath)
    mkdirSync(systemHomePath)
    realFs.writeFileSync(targetA, 'model = "original"\n')
    realFs.writeFileSync(targetB, 'model = "original"\nreview_model = "keep-b"\n')
    try {
      symlinkSync(targetA, systemConfigLink)
    } catch {
      return
    }
    realFs.writeFileSync(runtimeConfig, 'model = "original"\n')
    expect(snapshotCodexRuntimeSettingsBaseline(runtimeHomePath, { systemHomePath })).toBe(true)
    realFs.writeFileSync(runtimeConfig, 'model = "promoted"\n')

    hooks.onWrite = (path) => {
      if (dirname(path) === root && basename(path).startsWith('.') && path.endsWith('.tmp')) {
        hooks.onWrite = undefined
        unlinkSync(systemConfigLink)
        symlinkSync(targetB, systemConfigLink)
      }
    }

    expect(syncSystemConfigIntoManagedCodexHome({ runtimeHomePath, systemHomePath })).toBe(true)
    // Old targetA must stay untouched while the retry promotes into new targetB.
    expect(readFileSync(targetA, 'utf-8')).toBe('model = "original"\n')
    expect(readFileSync(targetB, 'utf-8')).toContain('model = "promoted"')
    expect(readFileSync(targetB, 'utf-8')).toContain('review_model = "keep-b"')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('retries promotion when a newer runtime edit lands before canonical publish', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-promotion-newer-runtime-')))
  try {
    const runtimeHomePath = join(root, 'managed')
    const systemHomePath = join(root, 'system')
    const runtimeConfig = join(runtimeHomePath, 'config.toml')
    const systemConfig = join(systemHomePath, 'config.toml')
    const homes = { runtimeHomePath, systemHomePath, guestHome: true }
    mkdirSync(runtimeHomePath)
    mkdirSync(systemHomePath)
    realFs.writeFileSync(runtimeConfig, 'model = "A"\n')
    realFs.writeFileSync(systemConfig, 'model = "A"\n')
    expect(snapshotCodexRuntimeSettingsBaseline(runtimeHomePath, { systemHomePath })).toBe(true)
    const baselinePath = getCodexSettingsBaselinePath(runtimeHomePath)
    realFs.writeFileSync(runtimeConfig, 'model = "B"\n')

    hooks.onOpen = (path) => {
      if (path === systemConfig) {
        // Fires after promotion read runtime "B" and before it collects/publishes scalar changes.
        hooks.onOpen = undefined
        realFs.writeFileSync(runtimeConfig, 'model = "C"\n')
      }
    }

    expect(syncSystemConfigIntoManagedCodexHome(homes)).toBe(true)
    expect(readFileSync(systemConfig, 'utf-8')).toContain('model = "C"')
    expect(readFileSync(systemConfig, 'utf-8')).not.toContain('model = "B"')
    expect(readFileSync(runtimeConfig, 'utf-8')).toContain('model = "C"')
    expect(JSON.parse(readFileSync(baselinePath, 'utf-8'))).toMatchObject({
      settings: { model: '"C"' }
    })

    // A follow-up pass must keep "C" instead of overwriting it with a stranded "B".
    expect(syncSystemConfigIntoManagedCodexHome(homes)).toBe(true)
    expect(readFileSync(systemConfig, 'utf-8')).toContain('model = "C"')
    expect(readFileSync(runtimeConfig, 'utf-8')).toContain('model = "C"')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
