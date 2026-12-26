import {
  lstatSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { replaceFile } from './claude-code-theme-sync'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

describe('replaceFile', () => {
  it('updates a symlink target without replacing the user link', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-claude-theme-'))
    roots.push(root)
    const target = join(root, 'dotfiles', 'orca.json')
    const link = join(root, 'config', 'themes', 'orca.json')
    const { mkdir } = await import('node:fs/promises')
    await mkdir(join(root, 'dotfiles'), { recursive: true })
    await mkdir(join(root, 'config', 'themes'), { recursive: true })
    writeFileSync(target, 'before\n')
    symlinkSync(realpathSync(target), link)

    await replaceFile(link, 'after\n')

    expect(lstatSync(link).isSymbolicLink()).toBe(true)
    expect(readFileSync(target, 'utf8')).toBe('after\n')
  })
})
