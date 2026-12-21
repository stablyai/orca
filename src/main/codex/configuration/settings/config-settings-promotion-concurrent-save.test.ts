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
    expect(snapshotCodexRuntimeSettingsBaseline(runtimeHomePath, { systemHomePath })).toBe(true)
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

it('keeps a pending approval edit with its original home across a source switch', () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-codex-source-'))
  try {
    const runtimeHomePath = join(root, 'managed')
    const first = join(root, 'first')
    const second = join(root, 'second')
    const original = 'approval_policy = "on-request"\n'
    const edited = 'approval_policy = "never"\n'
    const sync = (systemHomePath: string) =>
      syncSystemConfigIntoManagedCodexHome({ runtimeHomePath, systemHomePath })
    mkdirSync(runtimeHomePath)
    for (const home of [first, second]) {
      mkdirSync(home)
      writeFileSync(join(home, 'config.toml'), original)
    }
    expect(sync(first)).toBe(true)
    writeFileSync(join(runtimeHomePath, 'config.toml'), edited)
    expect(sync(second)).toBe(false)
    expect(readFileSync(join(second, 'config.toml'), 'utf8')).toBe(original)
    expect(sync(first)).toBe(true)
    expect(readFileSync(join(first, 'config.toml'), 'utf8')).toBe(edited)
    expect(sync(second)).toBe(true)
    expect(readFileSync(join(runtimeHomePath, 'config.toml'), 'utf8')).toContain(original.trim())
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
