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
import {
  syncSystemConfigIntoLegacySharedCodexHome,
  syncSystemConfigIntoManagedCodexHome
} from './codex-config-mirror'
import { snapshotCodexRuntimeSettingsBaseline } from './config-settings-promotion'

const hooks = vi.hoisted(
  (): {
    onOpen: ((path: string) => void) | undefined
    onClosePath: ((path: string) => void) | undefined
    onWrite: ((path: string) => void) | undefined
  } => ({ onOpen: undefined, onClosePath: undefined, onWrite: undefined })
)

vi.mock('electron', () => ({ app: {} }))
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  const openPaths = new Map<number, string>()
  return {
    ...actual,
    openSync(...args: Parameters<typeof actual.openSync>) {
      const targetPath = String(args[0])
      hooks.onOpen?.(targetPath)
      const fd = actual.openSync(...args)
      openPaths.set(fd, targetPath)
      return fd
    },
    closeSync(...args: Parameters<typeof actual.closeSync>) {
      const targetPath = openPaths.get(args[0])
      openPaths.delete(args[0])
      actual.closeSync(...args)
      if (targetPath !== undefined) {
        hooks.onClosePath?.(targetPath)
      }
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
  hooks.onClosePath = undefined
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
    expect(snapshotCodexRuntimeSettingsBaseline(runtimeHomePath)).toBe(true)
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

it('snapshots the published mirror bytes instead of swallowing a concurrent save before baseline write', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-mirror-baseline-race-')))
  try {
    const runtimeHomePath = join(root, 'managed')
    const systemHomePath = join(root, 'system')
    const runtimeConfig = join(runtimeHomePath, 'config.toml')
    const systemConfig = join(systemHomePath, 'config.toml')
    const homes = { runtimeHomePath, systemHomePath, guestHome: true }
    mkdirSync(runtimeHomePath)
    mkdirSync(systemHomePath)
    realFs.writeFileSync(runtimeConfig, 'model = "v1"\n')
    realFs.writeFileSync(systemConfig, 'model = "v1"\n')
    expect(snapshotCodexRuntimeSettingsBaseline(runtimeHomePath)).toBe(true)
    // Converge runtime-owned sections (e.g. daemon socket guard on long temp paths) so the next mirror skips rewrite.
    expect(syncSystemConfigIntoManagedCodexHome(homes)).toBe(true)

    const baselinePath = getCodexSettingsBaselinePath(runtimeHomePath)
    let runtimeCloses = 0
    hooks.onClosePath = (path) => {
      if (path === runtimeConfig) {
        runtimeCloses += 1
        // 1st close is promotion's read; 2nd close is mirror's read, right before baseline snapshot runs.
        if (runtimeCloses === 2) {
          hooks.onClosePath = undefined
          realFs.writeFileSync(runtimeConfig, 'model = "v2-after-mirror"\n')
        }
      }
    }

    expect(syncSystemConfigIntoManagedCodexHome(homes)).toBe(true)
    expect(JSON.parse(readFileSync(baselinePath, 'utf-8'))).toMatchObject({
      settings: { model: '"v1"' }
    })

    // Because the baseline still records v1, the next pass promotes v2-after-mirror to system.
    expect(syncSystemConfigIntoManagedCodexHome(homes)).toBe(true)
    expect(readFileSync(systemConfig, 'utf-8')).toContain('model = "v2-after-mirror"')
    expect(readFileSync(runtimeConfig, 'utf-8')).toContain('model = "v2-after-mirror"')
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
    expect(snapshotCodexRuntimeSettingsBaseline(runtimeHomePath)).toBe(true)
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

it('seeds a fresh legacy shared mirror without reading an unreadable baseline', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-legacy-fresh-baseline-')))
  try {
    const runtimeHomePath = join(root, 'legacy-managed')
    const systemHomePath = join(root, 'system')
    const runtimeConfig = join(runtimeHomePath, 'config.toml')
    const systemConfig = join(systemHomePath, 'config.toml')
    const baselinePath = getCodexSettingsBaselinePath(runtimeHomePath)
    mkdirSync(runtimeHomePath)
    mkdirSync(systemHomePath)
    realFs.writeFileSync(systemConfig, 'model = "fresh-legacy"\n')
    realFs.writeFileSync(baselinePath, '{"version":1}\n')

    hooks.onOpen = (path) => {
      if (path === baselinePath) {
        throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' })
      }
    }

    syncSystemConfigIntoLegacySharedCodexHome({ runtimeHomePath, systemHomePath })
    expect(readFileSync(runtimeConfig, 'utf-8')).toContain('model = "fresh-legacy"')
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
    expect(snapshotCodexRuntimeSettingsBaseline(runtimeHomePath)).toBe(true)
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

it('refuses to let a slower mirror pass overwrite a newer baseline written by a concurrent pass', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-stale-baseline-overwrite-')))
  try {
    const runtimeHomePath = join(root, 'managed')
    const systemHomePath = join(root, 'system')
    const runtimeConfig = join(runtimeHomePath, 'config.toml')
    const systemConfig = join(systemHomePath, 'config.toml')
    const homes = { runtimeHomePath, systemHomePath, guestHome: true }
    mkdirSync(runtimeHomePath)
    mkdirSync(systemHomePath)
    realFs.writeFileSync(runtimeConfig, 'model = "v1"\n')
    realFs.writeFileSync(systemConfig, 'model = "v1"\n')
    expect(snapshotCodexRuntimeSettingsBaseline(runtimeHomePath)).toBe(true)
    // Converge runtime-owned sections so Pass A skips rewriting runtimeConfig and reaches baseline snapshot.
    expect(syncSystemConfigIntoManagedCodexHome(homes)).toBe(true)
    const baselinePath = getCodexSettingsBaselinePath(runtimeHomePath)

    // Pass A finishes mirroring v1; right before its baseline snapshot, canonical changes to v2 and Pass B mirrors v2.
    let runtimeCloses = 0
    hooks.onClosePath = (path) => {
      if (path === runtimeConfig) {
        runtimeCloses += 1
        if (runtimeCloses === 2) {
          hooks.onClosePath = undefined
          realFs.writeFileSync(systemConfig, 'model = "v2"\n')
          expect(syncSystemConfigIntoManagedCodexHome(homes)).toBe(true)
          expect(JSON.parse(readFileSync(baselinePath, 'utf-8'))).toMatchObject({
            settings: { model: '"v2"' }
          })
        }
      }
    }

    // Pass A must detect that the baseline moved to v2 and refuse to overwrite it with v1.
    expect(syncSystemConfigIntoManagedCodexHome(homes)).toBe(false)
    expect(JSON.parse(readFileSync(baselinePath, 'utf-8'))).toMatchObject({
      settings: { model: '"v2"' }
    })

    // A later runtime edit to v3 must still promote cleanly over v2.
    realFs.writeFileSync(runtimeConfig, 'model = "v3"\n')
    expect(syncSystemConfigIntoManagedCodexHome(homes)).toBe(true)
    expect(readFileSync(systemConfig, 'utf-8')).toContain('model = "v3"')
    expect(readFileSync(runtimeConfig, 'utf-8')).toContain('model = "v3"')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('refuses to mirror v2 when a concurrent pass already advanced the baseline after promotion', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-baseline-advance-mid-pass-')))
  try {
    const runtimeHomePath = join(root, 'managed')
    const systemHomePath = join(root, 'system')
    const runtimeConfig = join(runtimeHomePath, 'config.toml')
    const systemConfig = join(systemHomePath, 'config.toml')
    const homes = { runtimeHomePath, systemHomePath, guestHome: true }
    mkdirSync(runtimeHomePath)
    mkdirSync(systemHomePath)
    realFs.writeFileSync(runtimeConfig, 'model = "v0"\n')
    realFs.writeFileSync(systemConfig, 'model = "v0"\n')
    expect(syncSystemConfigIntoManagedCodexHome(homes)).toBe(true)
    const baselinePath = getCodexSettingsBaselinePath(runtimeHomePath)

    // Keep runtime-owned sections intact so Pass Q advances the baseline while leaving runtime byte-identical.
    realFs.writeFileSync(
      runtimeConfig,
      readFileSync(runtimeConfig, 'utf-8').replace('model = "v0"', 'model = "v1"')
    )
    hooks.onOpen = (path) => {
      if (path === systemConfig && readFileSync(systemConfig, 'utf-8').includes('model = "v1"')) {
        hooks.onOpen = undefined
        // Pass P finished promoting v1; Pass Q advances baseline to v1, then user changes system to v2.
        expect(syncSystemConfigIntoManagedCodexHome(homes)).toBe(true)
        expect(JSON.parse(readFileSync(baselinePath, 'utf-8'))).toMatchObject({
          settings: { model: '"v1"' }
        })
        realFs.writeFileSync(systemConfig, 'model = "v2"\n')
      }
    }

    // Pass P must detect that the baseline moved to v1 and refuse to mirror v2 over it.
    expect(syncSystemConfigIntoManagedCodexHome(homes)).toBe(false)
    expect(readFileSync(runtimeConfig, 'utf-8')).toContain('model = "v1"')
    expect(syncSystemConfigIntoManagedCodexHome(homes)).toBe(true)
    expect(readFileSync(runtimeConfig, 'utf-8')).toContain('model = "v2"')
    expect(JSON.parse(readFileSync(baselinePath, 'utf-8'))).toMatchObject({
      settings: { model: '"v2"' }
    })

    // Selecting v1 back in runtime must be detected as a change from baseline v2 and promoted.
    realFs.writeFileSync(
      runtimeConfig,
      readFileSync(runtimeConfig, 'utf-8').replace('model = "v2"', 'model = "v1"')
    )
    expect(syncSystemConfigIntoManagedCodexHome(homes)).toBe(true)
    expect(readFileSync(systemConfig, 'utf-8')).toContain('model = "v1"')
    expect(readFileSync(runtimeConfig, 'utf-8')).toContain('model = "v1"')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('advances a diverged baseline when mirror still wins publication of runtime v2', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-baseline-advance-micro-')))
  try {
    const runtimeHomePath = join(root, 'managed')
    const systemHomePath = join(root, 'system')
    const runtimeConfig = join(runtimeHomePath, 'config.toml')
    const systemConfig = join(systemHomePath, 'config.toml')
    const homes = { runtimeHomePath, systemHomePath, guestHome: true }
    mkdirSync(runtimeHomePath)
    mkdirSync(systemHomePath)
    realFs.writeFileSync(runtimeConfig, 'model = "v0"\n')
    realFs.writeFileSync(systemConfig, 'model = "v0"\n')
    expect(syncSystemConfigIntoManagedCodexHome(homes)).toBe(true)
    const baselinePath = getCodexSettingsBaselinePath(runtimeHomePath)

    realFs.writeFileSync(
      runtimeConfig,
      readFileSync(runtimeConfig, 'utf-8').replace('model = "v0"', 'model = "v1"')
    )
    hooks.onOpen = (path) => {
      if (path === systemConfig && readFileSync(systemConfig, 'utf-8').includes('model = "v1"')) {
        hooks.onOpen = undefined
        // System moves to v2 after Pass P promoted v1, so Pass P proceeds to publish v2 into runtime.
        realFs.writeFileSync(systemConfig, 'model = "v2"\n')
      }
    }
    hooks.onWrite = (path) => {
      if (path.startsWith(`${runtimeConfig}.`) && path.endsWith('.tmp')) {
        hooks.onWrite = undefined
        // Right before Pass P replaces runtime with v2, a concurrent pass advances baseline to v1.
        expect(snapshotCodexRuntimeSettingsBaseline(runtimeHomePath)).toBe(true)
        expect(JSON.parse(readFileSync(baselinePath, 'utf-8'))).toMatchObject({
          settings: { model: '"v1"' }
        })
      }
    }

    // Pass P published v2 and runtime still holds v2, so baseline must advance to v2 instead of stranding at v1.
    expect(syncSystemConfigIntoManagedCodexHome(homes)).toBe(true)
    expect(readFileSync(runtimeConfig, 'utf-8')).toContain('model = "v2"')
    expect(JSON.parse(readFileSync(baselinePath, 'utf-8'))).toMatchObject({
      settings: { model: '"v2"' }
    })

    // Selecting v1 back in runtime must be detected as a change from baseline v2 and promoted.
    realFs.writeFileSync(
      runtimeConfig,
      readFileSync(runtimeConfig, 'utf-8').replace('model = "v2"', 'model = "v1"')
    )
    expect(syncSystemConfigIntoManagedCodexHome(homes)).toBe(true)
    expect(readFileSync(systemConfig, 'utf-8')).toContain('model = "v1"')
    expect(readFileSync(runtimeConfig, 'utf-8')).toContain('model = "v1"')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('recovers a malformed non-UTF-8 baseline so subsequent runtime edits promote cleanly', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-non-utf8-baseline-')))
  try {
    const runtimeHomePath = join(root, 'managed')
    const systemHomePath = join(root, 'system')
    const runtimeConfig = join(runtimeHomePath, 'config.toml')
    const systemConfig = join(systemHomePath, 'config.toml')
    const homes = { runtimeHomePath, systemHomePath, guestHome: true }
    mkdirSync(runtimeHomePath)
    mkdirSync(systemHomePath)
    realFs.writeFileSync(runtimeConfig, 'model = "v1"\n')
    realFs.writeFileSync(systemConfig, 'model = "v1"\n')
    const baselinePath = getCodexSettingsBaselinePath(runtimeHomePath)
    realFs.writeFileSync(baselinePath, Buffer.from([0xff]))

    expect(syncSystemConfigIntoManagedCodexHome(homes)).toBe(true)
    expect(JSON.parse(readFileSync(baselinePath, 'utf-8'))).toMatchObject({
      settings: { model: '"v1"' }
    })

    realFs.writeFileSync(runtimeConfig, 'model = "v2"\n')
    expect(syncSystemConfigIntoManagedCodexHome(homes)).toBe(true)
    expect(readFileSync(systemConfig, 'utf-8')).toContain('model = "v2"')
    expect(readFileSync(runtimeConfig, 'utf-8')).toContain('model = "v2"')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
