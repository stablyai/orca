import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import type * as NodeFs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { syncSystemConfigIntoManagedCodexHome } from './codex-config-mirror'
import { snapshotCodexRuntimeSettingsBaseline } from './config-settings-promotion'

const beforeMkdir = vi.hoisted(() => vi.fn<(path: unknown) => void>())

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof NodeFs>()
  return {
    ...fs,
    mkdirSync(...args: Parameters<typeof fs.mkdirSync>) {
      beforeMkdir(args[0])
      return fs.mkdirSync(...args)
    }
  }
})

it('keeps a system setting saved after promotion planned a different value', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-codex-promotion-')))
  try {
    const runtimeHomePath = join(root, 'managed')
    const systemHomePath = join(root, 'system')
    const runtimeConfig = join(runtimeHomePath, 'config.toml')
    const systemConfig = join(systemHomePath, 'config.toml')
    mkdirSync(runtimeHomePath)
    mkdirSync(systemHomePath)
    writeFileSync(runtimeConfig, 'model = "original"\n')
    writeFileSync(systemConfig, 'model = "original"\n')
    expect(snapshotCodexRuntimeSettingsBaseline(runtimeHomePath)).toBe(true)
    writeFileSync(runtimeConfig, 'model = "tab"\n')

    beforeMkdir.mockImplementation((path) => {
      if (path === systemHomePath) {
        beforeMkdir.mockReset()
        writeFileSync(systemConfig, 'model = "newer"\n')
      }
    })

    expect(syncSystemConfigIntoManagedCodexHome({ runtimeHomePath, systemHomePath })).toBe(true)
    expect(readFileSync(systemConfig, 'utf8')).toBe('model = "newer"\n')
    expect(readFileSync(runtimeConfig, 'utf8')).toContain('model = "newer"')
  } finally {
    beforeMkdir.mockReset()
    rmSync(root, { recursive: true, force: true })
  }
})

it("keeps a setting saved in Codex's /config panel across the next launch", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-codex-promotion-')))
  try {
    const homes = {
      runtimeHomePath: join(root, 'managed'),
      systemHomePath: join(root, 'system')
    }
    const runtimeConfig = join(homes.runtimeHomePath, 'config.toml')
    const systemConfig = join(homes.systemHomePath, 'config.toml')
    mkdirSync(homes.runtimeHomePath)
    mkdirSync(homes.systemHomePath)
    writeFileSync(systemConfig, 'model = "original"\n')
    expect(syncSystemConfigIntoManagedCodexHome(homes)).toBe(true)

    // What Codex writes for "Start in Vim mode" when the config has no [tui] table yet.
    const saved = `${readFileSync(runtimeConfig, 'utf8')}\n[tui]\nvim_mode_default = true\n`
    writeFileSync(runtimeConfig, saved)

    expect(syncSystemConfigIntoManagedCodexHome(homes)).toBe(true)
    expect(readFileSync(systemConfig, 'utf8')).toBe(
      'model = "original"\n\n[tui]\nvim_mode_default = true\n'
    )
    expect(readFileSync(runtimeConfig, 'utf8')).toContain('[tui]\nvim_mode_default = true\n')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('keeps Plan effort and memory choices across launches, and across the update that adds them', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-codex-promotion-')))
  try {
    const homes = {
      runtimeHomePath: join(root, 'managed'),
      systemHomePath: join(root, 'system')
    }
    const runtimeConfig = join(homes.runtimeHomePath, 'config.toml')
    const systemConfig = join(homes.systemHomePath, 'config.toml')
    mkdirSync(homes.runtimeHomePath)
    mkdirSync(homes.systemHomePath)
    const original = 'model = "original"\n\n[features]\nmemories = true\n'
    const plan = '\nplan_mode_reasoning_effort = "high"\n'
    const memories = '\n[memories]\ngenerate_memories = false\nuse_memories = false\n'
    const saved = `model = "original"${plan}\n[features]\nmemories = true\n${memories}`
    writeFileSync(systemConfig, original)
    expect(syncSystemConfigIntoManagedCodexHome(homes)).toBe(true)

    writeFileSync(runtimeConfig, saved)
    expect(syncSystemConfigIntoManagedCodexHome(homes)).toBe(true)
    expect(readFileSync(systemConfig, 'utf8')).toBe(saved)
    expect(readFileSync(runtimeConfig, 'utf8')).toContain(plan)
    expect(readFileSync(runtimeConfig, 'utf8')).toContain(memories)

    // An older Orca's baseline lacks the new keys; its version 1 lacks every unset key.
    writeFileSync(runtimeConfig, original)
    writeFileSync(
      join(homes.runtimeHomePath, '.orca-config-settings-baseline.json'),
      JSON.stringify({ version: 1, settings: { model: '"original"' } })
    )
    writeFileSync(systemConfig, `sandbox_mode = "danger-full-access"\n${saved}`)
    expect(syncSystemConfigIntoManagedCodexHome(homes)).toBe(true)
    expect(readFileSync(runtimeConfig, 'utf8')).toContain(plan)
    expect(readFileSync(runtimeConfig, 'utf8')).toContain(memories)
    expect(readFileSync(runtimeConfig, 'utf8')).not.toContain('sandbox_mode')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
