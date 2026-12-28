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
