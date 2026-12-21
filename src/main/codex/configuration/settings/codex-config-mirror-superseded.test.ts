import { expect, it, vi } from 'vitest'
import type * as NodeFs from 'node:fs'
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getCodexSettingsBaselinePath } from './config-settings-baseline'
import { syncSystemConfigIntoManagedCodexHome } from './codex-config-mirror'
import { snapshotCodexRuntimeSettingsBaseline } from './config-settings-promotion'

vi.mock('electron', () => ({ app: {} }))
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof NodeFs>()
  return { ...fs, renameSync: vi.fn(fs.renameSync) }
})

const fs = await vi.importActual<typeof NodeFs>('node:fs')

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
    expect(snapshotCodexRuntimeSettingsBaseline(runtimeHomePath, { systemHomePath })).toBe(true)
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
