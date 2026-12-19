import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type * as fsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WATCHER_ROOT_DELETED } from '../parcel-watcher-process-failure'

let onStat: ((path: string) => void) | null = null

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof fsPromises>()
  return {
    ...actual,
    stat: async (...args: Parameters<typeof actual.stat>) => {
      const result = await actual.stat(...args)
      onStat?.(String(args[0]))
      return result
    }
  }
})

const { startFileWatcher } = await import('./parcel-watcher-file-subscription')

let dir = ''
afterEach(() => {
  onStat = null
  if (dir) {
    rmSync(dir, { recursive: true, force: true })
    dir = ''
  }
})

describe('startFileWatcher', () => {
  it('rejects when the file disappears between stat and initial bind', async () => {
    dir = mkdtempSync(join(tmpdir(), 'file-sub-'))
    const path = join(dir, 'gone.txt')
    writeFileSync(path, 'hello')
    onStat = (target) => rmSync(target, { force: true })
    const onError = vi.fn()
    await expect(startFileWatcher(path, vi.fn(), () => Promise.resolve(), onError)).rejects.toThrow(
      WATCHER_ROOT_DELETED
    )
    expect(onError).not.toHaveBeenCalled()
  })
})
