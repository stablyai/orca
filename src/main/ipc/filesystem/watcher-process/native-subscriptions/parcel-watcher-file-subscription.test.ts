import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import type * as fsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Event as WatcherEvent } from '@parcel/watcher'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WATCHER_ROOT_DELETED } from '../../../../filesystem/watcher-process/parcel-watcher-process-failure'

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

  it('emits delete and root-deleted error when the file disappears between refresh stat and rebind', async () => {
    dir = mkdtempSync(join(tmpdir(), 'file-sub-'))
    const path = join(dir, 'rebind-gone.txt')
    writeFileSync(path, 'one')
    const events: WatcherEvent[] = []
    const updated = Promise.withResolvers<void>()
    const ended = Promise.withResolvers<string>()
    const subscription = await startFileWatcher(
      path,
      (batch) => {
        events.push(...batch)
        updated.resolve()
      },
      () => Promise.resolve(),
      ended.resolve
    )
    try {
      const firstReplacement = join(dir, 'replacement-1.txt')
      writeFileSync(firstReplacement, 'two!')
      renameSync(firstReplacement, path)
      // Either the post-bind stat or a native event can notice the replacement first.
      await updated.promise
      expect(events).toEqual([{ type: 'update', path }])

      onStat = (target) => {
        onStat = null
        rmSync(target, { force: true })
      }
      const secondReplacement = join(dir, 'replacement-2.txt')
      writeFileSync(secondReplacement, 'three')
      renameSync(secondReplacement, path)
      expect(await ended.promise).toBe(WATCHER_ROOT_DELETED)
      expect(events).toEqual([
        { type: 'update', path },
        { type: 'delete', path }
      ])
    } finally {
      await subscription.unsubscribe()
    }
  })
})
