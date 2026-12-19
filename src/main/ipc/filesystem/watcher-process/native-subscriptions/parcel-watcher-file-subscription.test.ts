import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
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
  vi.useRealTimers()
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

  it('emits delete and root-deleted error when the file disappears between refresh stat and rebind', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    dir = mkdtempSync(join(tmpdir(), 'file-sub-'))
    const path = join(dir, 'rebind-gone.txt')
    writeFileSync(path, 'one')
    const onEvents = vi.fn()
    const onError = vi.fn()
    const subscription = await startFileWatcher(path, onEvents, () => Promise.resolve(), onError)
    try {
      await vi.advanceTimersByTimeAsync(50)
      expect(vi.getTimerCount()).toBe(0)

      const firstReplacement = join(dir, 'replacement-1.txt')
      writeFileSync(firstReplacement, 'two!')
      renameSync(firstReplacement, path)
      await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1))
      await vi.advanceTimersByTimeAsync(200)
      await vi.waitFor(() => expect(onEvents).toHaveBeenCalledWith([{ type: 'update', path }]))
      expect(onError).not.toHaveBeenCalled()

      await vi.advanceTimersByTimeAsync(50)
      expect(vi.getTimerCount()).toBe(0)

      onStat = (target) => {
        onStat = null
        rmSync(target, { force: true })
      }
      const secondReplacement = join(dir, 'replacement-2.txt')
      writeFileSync(secondReplacement, 'three')
      renameSync(secondReplacement, path)
      await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1))
      await vi.advanceTimersByTimeAsync(200)
      await vi.waitFor(() => expect(onError).toHaveBeenCalledWith(WATCHER_ROOT_DELETED))
      expect(onEvents).toHaveBeenLastCalledWith([{ type: 'delete', path }])
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      await subscription.unsubscribe()
    }
  })
})
