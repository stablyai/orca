import {
  lstatSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import type * as NodeFs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { writeTomlConfigAtomically } from './config-toml-atomic-write'

const beforeTempWrite = vi.hoisted(() => vi.fn<(path: string) => void>())

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  return {
    ...actual,
    writeFileSync(...args: Parameters<typeof actual.writeFileSync>) {
      beforeTempWrite(String(args[0]))
      return actual.writeFileSync(...args)
    }
  }
})

afterEach(() => {
  beforeTempWrite.mockReset()
})

it('refuses to publish when a regular config path is replaced by a symlink before rename', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-toml-retarget-reg-')))
  try {
    const configPath = join(root, 'config.toml')
    const externalTarget = join(root, 'external.toml')
    writeFileSync(configPath, 'model = "v1"\n')
    writeFileSync(externalTarget, 'model = "external"\n')

    let symlinkCreated = false
    beforeTempWrite.mockImplementation((path) => {
      if (path.endsWith('.tmp')) {
        beforeTempWrite.mockReset()
        unlinkSync(configPath)
        try {
          symlinkSync(externalTarget, configPath)
          symlinkCreated = true
        } catch {
          // Restore on platforms without symlink privilege.
          writeFileSync(configPath, 'model = "v1"\n')
        }
      }
    })

    const result = writeTomlConfigAtomically(configPath, 'model = "v2"\n', 'model = "v1"\n', {
      backup: false
    })
    if (symlinkCreated) {
      expect(result).toBe(false)
      expect(lstatSync(configPath).isSymbolicLink()).toBe(true)
      expect(readFileSync(externalTarget, 'utf-8')).toBe('model = "external"\n')
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('refuses to publish when a symlinked config is retargeted or turned dangling before rename', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-toml-retarget-link-')))
  try {
    const targetA = join(root, 'target-a.toml')
    const targetB = join(root, 'target-b.toml')
    const missingTarget = join(root, 'missing-target.toml')
    const configLink = join(root, 'config.toml')
    writeFileSync(targetA, 'model = "v1"\n')
    writeFileSync(targetB, 'model = "b-live"\n')
    try {
      symlinkSync(targetA, configLink)
    } catch {
      return
    }

    // Case 1: retargeted to a different existing file.
    beforeTempWrite.mockImplementation((path) => {
      if (path.endsWith('.tmp')) {
        beforeTempWrite.mockReset()
        unlinkSync(configLink)
        symlinkSync(targetB, configLink)
      }
    })
    expect(
      writeTomlConfigAtomically(configLink, 'model = "v2"\n', 'model = "v1"\n', { backup: false })
    ).toBe(false)
    expect(readFileSync(targetA, 'utf-8')).toBe('model = "v1"\n')
    expect(readFileSync(targetB, 'utf-8')).toBe('model = "b-live"\n')

    // Case 2: retargeted to a dangling symlink.
    unlinkSync(configLink)
    symlinkSync(targetA, configLink)
    beforeTempWrite.mockImplementation((path) => {
      if (path.endsWith('.tmp')) {
        beforeTempWrite.mockReset()
        unlinkSync(configLink)
        symlinkSync(missingTarget, configLink)
      }
    })
    expect(
      writeTomlConfigAtomically(configLink, 'model = "v2"\n', 'model = "v1"\n', { backup: false })
    ).toBe(false)
    expect(readFileSync(targetA, 'utf-8')).toBe('model = "v1"\n')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
