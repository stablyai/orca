import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { mayBeJjWorkspace } from './workspace-cleanup-checked-deletion'

const dirs: string[] = []
function checkout(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cleanup-jj-hold-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('mayBeJjWorkspace', () => {
  it('keeps a checkout with a .jj directory', async () => {
    const dir = checkout()
    mkdirSync(join(dir, '.jj'))
    await expect(mayBeJjWorkspace(dir)).resolves.toBe(true)
  })

  it('lets cleanup remove a plain Git checkout, and one whose .jj is a file jj ignores', async () => {
    const plain = checkout()
    await expect(mayBeJjWorkspace(plain)).resolves.toBe(false)
    const withFile = checkout()
    writeFileSync(join(withFile, '.jj'), '')
    await expect(mayBeJjWorkspace(withFile)).resolves.toBe(false)
  })

  it('keeps the checkout when the check is cancelled before it answers', async () => {
    const dir = checkout()
    await expect(mayBeJjWorkspace(dir, AbortSignal.abort())).resolves.toBe(true)
  })
})
