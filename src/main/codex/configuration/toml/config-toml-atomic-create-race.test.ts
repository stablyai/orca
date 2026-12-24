import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import type * as NodeFs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { writeTomlConfigAtomically } from './config-toml-atomic-write'

const beforePublish = vi.hoisted(() => vi.fn<(target: string) => void>())
const beforeLink = vi.hoisted(() => vi.fn<(target: string) => void>())

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof NodeFs>()
  return {
    ...fs,
    linkSync(source: string, target: string) {
      beforePublish(target)
      beforeLink(target)
      fs.linkSync(source, target)
    },
    renameSync(source: string, target: string) {
      beforePublish(target)
      fs.renameSync(source, target)
    }
  }
})

it('creates config when a Windows sharing violation prevents linking the staged file', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-codex-create-')))
  const target = join(root, 'config.toml')
  const platform = process.platform
  try {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    beforeLink.mockImplementation((destination) => {
      if (destination === target) {
        throw Object.assign(new Error('sharing violation'), { code: 'EBUSY' })
      }
    })

    const saved = 'model = "first"\n'
    expect(writeTomlConfigAtomically(target, saved, null)).toBe(true)
    expect(readFileSync(target, 'utf8')).toBe(saved)
  } finally {
    Object.defineProperty(process, 'platform', { value: platform })
    beforeLink.mockReset()
    rmSync(root, { recursive: true, force: true })
  }
})

it('keeps a config created by another writer during first publication', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-codex-create-')))
  try {
    const target = join(root, 'config.toml')
    beforePublish.mockImplementation((destination) => {
      if (destination === target) {
        beforePublish.mockReset()
        writeFileSync(target, 'model = "newer"\n')
      }
    })

    expect(writeTomlConfigAtomically(target, 'model = "older"\n', null)).toBe(false)
    expect(readFileSync(target, 'utf8')).toBe('model = "newer"\n')
  } finally {
    beforePublish.mockReset()
    rmSync(root, { recursive: true, force: true })
  }
})
