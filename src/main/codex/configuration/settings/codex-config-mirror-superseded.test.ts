import { expect, it, vi } from 'vitest'
import type * as NodeFs from 'node:fs'
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getCodexSettingsBaselinePath } from './config-settings-baseline'
import { syncSystemConfigIntoManagedCodexHome } from './codex-config-mirror'
import { snapshotCodexRuntimeSettingsBaseline } from './config-settings-promotion'
import { runExclusivelyForCodexTrustConfig } from '../../trust/toml/codex-trust-config-mutation-queue'

vi.mock('electron', () => ({ app: {} }))
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof NodeFs>()
  return {
    ...fs,
    linkSync: vi.fn(fs.linkSync),
    openSync: vi.fn(fs.openSync),
    renameSync: vi.fn(fs.renameSync)
  }
})

const fs = await vi.importActual<typeof NodeFs>('node:fs')

it('leaves the config and the held file alone while the history worker publishes', async () => {
  const runtimeHomePath = mkdtempSync(join(tmpdir(), 'orca-codex-held-config-'))
  const runtimeConfig = join(runtimeHomePath, 'config.toml')
  const heldPath = `${runtimeConfig}.orca-guarded`
  const systemHomePath = join(runtimeHomePath, 'system')
  const homes = { runtimeHomePath, systemHomePath, guestHome: true }
  const runOutsideLane = AsyncLocalStorage.snapshot()
  try {
    mkdirSync(systemHomePath)
    writeFileSync(join(systemHomePath, 'config.toml'), 'model = "from-system"\n')
    writeFileSync(heldPath, 'model = "previous"\n')
    writeFileSync(runtimeConfig, 'model = "previous"\nsqlite_home = "/store"\n')

    await runExclusivelyForCodexTrustConfig(runtimeConfig, async () => {
      expect(runOutsideLane(() => syncSystemConfigIntoManagedCodexHome(homes))).toBe(false)
      expect(readFileSync(heldPath, 'utf8')).toBe('model = "previous"\n')
      expect(readFileSync(runtimeConfig, 'utf8')).toBe(
        'model = "previous"\nsqlite_home = "/store"\n'
      )
    })
  } finally {
    rmSync(runtimeHomePath, { force: true, recursive: true })
  }
})

it('keeps a newer mirror baseline when another mirror would record its older snapshot', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-codex-baseline-'))
  const runtimeHomePath = join(dir, 'managed')
  const systemHomePath = join(dir, 'system')
  const runtimeConfig = join(runtimeHomePath, 'config.toml')
  const systemConfig = join(systemHomePath, 'config.toml')
  const baselinePath = getCodexSettingsBaselinePath(runtimeHomePath)
  const homes = { runtimeHomePath, systemHomePath, guestHome: true }
  const runOutsideLane = AsyncLocalStorage.snapshot()

  try {
    mkdirSync(runtimeHomePath)
    mkdirSync(systemHomePath)
    writeFileSync(runtimeConfig, 'model = "old"\n')
    writeFileSync(systemConfig, 'model = "old"\n')
    expect(snapshotCodexRuntimeSettingsBaseline(runtimeHomePath)).toBe(true)

    await runExclusivelyForCodexTrustConfig(runtimeConfig, async () => {
      const runOnLane = AsyncLocalStorage.snapshot()
      const publishNewerBaseline = () => {
        writeFileSync(runtimeConfig, 'model = "new"\n')
        expect(runOnLane(() => syncSystemConfigIntoManagedCodexHome(homes))).toBe(true)
      }
      let baselineReads = 0
      vi.mocked(openSync).mockImplementation((...args) => {
        if (args[0] === baselinePath && ++baselineReads === 2) {
          vi.mocked(openSync).mockImplementation(fs.openSync)
          publishNewerBaseline()
        }
        return fs.openSync(...args)
      })
      if (!runOutsideLane(() => syncSystemConfigIntoManagedCodexHome(homes))) {
        vi.mocked(openSync).mockImplementation(fs.openSync)
        publishNewerBaseline()
      }
    })

    writeFileSync(runtimeConfig, 'model = "newer"\n')
    expect(syncSystemConfigIntoManagedCodexHome(homes)).toBe(true)
    expect(readFileSync(systemConfig, 'utf8')).toBe('model = "newer"\n')
  } finally {
    vi.mocked(openSync).mockImplementation(fs.openSync)
    rmSync(dir, { force: true, recursive: true })
  }
})

it('promotes a tab save from either side of the mirror publication on the next pass', () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-config-mirror-'))
  const runtimeHomePath = join(dir, 'managed')
  const systemHomePath = join(dir, 'system')
  const runtimeConfig = join(runtimeHomePath, 'config.toml')
  const systemConfig = join(systemHomePath, 'config.toml')
  const editorFile = join(dir, 'editor.tmp')
  const homes = { runtimeHomePath, systemHomePath, guestHome: true }
  const save = (model: string): void => {
    writeFileSync(editorFile, `model = "${model}"\n`)
    fs.renameSync(editorFile, runtimeConfig)
  }
  try {
    mkdirSync(runtimeHomePath)
    mkdirSync(systemHomePath)
    save('old')
    expect(snapshotCodexRuntimeSettingsBaseline(runtimeHomePath)).toBe(true)
    writeFileSync(systemConfig, 'model = "old"\nmodel_provider = "openai"\n')
    let systemReads = 0
    vi.mocked(openSync).mockImplementation((...args) => {
      if (args[0] === systemConfig && ++systemReads === 2) {
        save('before-publish')
      }
      return fs.openSync(...args)
    })
    expect.soft(syncSystemConfigIntoManagedCodexHome(homes)).toBe(false)
    expect.soft(readFileSync(runtimeConfig, 'utf8')).toContain('model = "before-publish"')
    vi.mocked(openSync).mockImplementation(fs.openSync)
    expect(syncSystemConfigIntoManagedCodexHome(homes)).toBe(true)
    expect.soft(readFileSync(systemConfig, 'utf8')).toContain('model = "before-publish"')

    writeFileSync(systemConfig, 'model = "from-system-again"\n')
    vi.mocked(linkSync).mockImplementation((source, target) => {
      fs.linkSync(source, target)
      if (target === runtimeConfig) {
        save('after-publish')
      }
    })
    expect(syncSystemConfigIntoManagedCodexHome(homes)).toBe(true)
    expect(readFileSync(runtimeConfig, 'utf8')).toBe('model = "after-publish"\n')
    vi.mocked(linkSync).mockImplementation(fs.linkSync)
    expect(syncSystemConfigIntoManagedCodexHome(homes)).toBe(true)
    expect(readFileSync(systemConfig, 'utf8')).toBe('model = "after-publish"\n')
  } finally {
    vi.mocked(openSync).mockImplementation(fs.openSync)
    vi.mocked(linkSync).mockImplementation(fs.linkSync)
    rmSync(dir, { force: true, recursive: true })
  }
})

it('retries the mirror when a save prevents the daemon guard from reaching the managed config', () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-config-mirror-'))
  const runtimeHomePath = join(dir, 'managed-home-'.repeat(10))
  const systemHomePath = join(dir, 'system')
  const runtimeConfig = join(runtimeHomePath, 'config.toml')
  const editorFile = join(dir, 'editor.tmp')
  const homes = { runtimeHomePath, systemHomePath, guestHome: true }
  const saved = 'model = "latest"\n'
  try {
    mkdirSync(runtimeHomePath)
    mkdirSync(systemHomePath)
    writeFileSync(runtimeConfig, 'model = "previous"\n')
    expect(snapshotCodexRuntimeSettingsBaseline(runtimeHomePath)).toBe(true)
    const baselinePath = getCodexSettingsBaselinePath(runtimeHomePath)
    const baseline = readFileSync(baselinePath, 'utf8')

    vi.mocked(renameSync).mockImplementation((source, target) => {
      if (source === runtimeConfig) {
        // Change even the second snapshot so the existing fallback guard also loses its write.
        const concurrent = readFileSync(runtimeConfig, 'utf8') === saved ? `${saved}\n` : saved
        writeFileSync(editorFile, concurrent)
        fs.renameSync(editorFile, runtimeConfig)
      }
      fs.renameSync(source, target)
    })

    expect(syncSystemConfigIntoManagedCodexHome(homes)).toBe(false)
    expect(readFileSync(runtimeConfig, 'utf8').trim()).toBe(saved.trim())
    expect(readFileSync(baselinePath, 'utf8')).toBe(baseline)

    vi.mocked(renameSync).mockImplementation(fs.renameSync)
    expect(syncSystemConfigIntoManagedCodexHome(homes)).toBe(true)
    expect(readFileSync(runtimeConfig, 'utf8')).toContain('daemon_auto_start = false')
    expect(readFileSync(runtimeConfig, 'utf8')).toContain(saved.trim())
  } finally {
    vi.mocked(renameSync).mockImplementation(fs.renameSync)
    rmSync(dir, { force: true, recursive: true })
  }
})
import { AsyncLocalStorage } from 'node:async_hooks'
