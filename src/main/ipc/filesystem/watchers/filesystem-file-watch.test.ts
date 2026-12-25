import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { WebContents } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  WatcherProcessCallback,
  WatcherProcessHooks
} from '../../../filesystem/watcher-process/parcel-watcher-process-subscription'
import { WATCHER_ROOT_DELETED } from '../../../filesystem/watcher-process/parcel-watcher-process-failure'

type FakeWatch = {
  callback: WatcherProcessCallback
  hooks: WatcherProcessHooks
  unsubscribe: ReturnType<typeof vi.fn>
  settle: () => void
}
const subscribes: FakeWatch[] = []
const authorizations: Promise<unknown>[] = []
let holdSubscribes = false

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
vi.mock('../access/local-file-access-resolution', () => ({
  resolveLocalFileRequestPath: (path: string) => Promise.resolve(path)
}))
vi.mock('../../../wsl/filesystem/wsl-unc-access-gate', () => ({
  guardWslUncPathAccess: <T>(_path: string, access: () => Promise<T>) => {
    const pending = access()
    authorizations.push(pending)
    return pending
  }
}))
vi.mock('../watcher-process/parcel-watcher-process', () => ({
  subscribeViaWatcherProcess: (
    _dir: string,
    callback: WatcherProcessCallback,
    _opts: unknown,
    hooks: WatcherProcessHooks
  ) =>
    new Promise((resolve, reject) => {
      const unsubscribe = vi.fn(() => Promise.resolve())
      const watch: FakeWatch = {
        callback,
        hooks,
        unsubscribe,
        settle: () => resolve({ unsubscribe })
      }
      subscribes.push(watch)
      hooks.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      if (!holdSubscribes) {
        watch.settle()
      }
    })
}))

const { watchFile, unwatchFile, closeAllFileWatches } = await import('./filesystem-file-watch')
const { acquireFileWatchEntry, getFileWatchCount } = await import('./filesystem-file-watch-entry')

type FakeSender = WebContents & { sent: unknown[]; emit: (event: string) => boolean }
let nextSenderId = 1
function fakeSender(): FakeSender {
  const sent: unknown[] = []
  const sender = Object.assign(new EventEmitter(), {
    id: nextSenderId++,
    sent,
    isDestroyed: () => false,
    send: (_channel: string, payload: unknown) => sent.push(payload)
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the owner only uses id, isDestroyed, send, on and removeListener.
  return sender as unknown as FakeSender
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: authorization is mocked above, so the store is never read.
const store = {} as never
let dir: string

beforeEach(async () => {
  dir = await realpath(mkdtempSync(join(tmpdir(), 'file-watch-unit-')))
  subscribes.length = 0
  authorizations.length = 0
  holdSubscribes = false
})

afterEach(() => {
  closeAllFileWatches()
  vi.useRealTimers()
  rmSync(dir, { recursive: true, force: true })
})

describe('filesystem file watch regressions', () => {
  it('stops polling and notifies unavailable when a missing path returns as a directory', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const path = join(dir, 'recreated-as-dir.txt')
    writeFileSync(path, 'one')
    const sender = fakeSender()
    await watchFile(sender, { id: 'a', filePath: path }, store)
    rmSync(path)
    subscribes[0].hooks.onTerminalError?.(new Error(WATCHER_ROOT_DELETED))
    await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1))
    mkdirSync(path)
    await vi.advanceTimersByTimeAsync(5_000)
    await vi.waitFor(() =>
      expect(sender.sent).toContainEqual({ filePath: path, kind: 'unavailable' })
    )
    expect(getFileWatchCount()).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('closes and notifies unavailable when refresh sees a non-file path', async () => {
    const path = join(dir, 'replaced-with-dir.txt')
    writeFileSync(path, 'one')
    const sender = fakeSender()
    await watchFile(sender, { id: 'a', filePath: path }, store)
    rmSync(path)
    mkdirSync(path)
    subscribes[0].callback(null, [{ type: 'update', path }])
    await vi.waitFor(() => expect(sender.sent).toEqual([{ filePath: path, kind: 'unavailable' }]))
    expect(getFileWatchCount()).toBe(0)
    expect(subscribes[0].unsubscribe).toHaveBeenCalledTimes(1)
  })

  it('returns unavailable for watches released or destroyed during shared pending setup', async () => {
    const path = join(dir, 'shared-pending.txt')
    writeFileSync(path, 'one')
    const [released, destroyed, kept] = [fakeSender(), fakeSender(), fakeSender()]
    holdSubscribes = true
    const releasedPending = watchFile(released, { id: 'a', filePath: path }, store)
    const destroyedPending = watchFile(destroyed, { id: 'b', filePath: path }, store)
    const keptPending = watchFile(kept, { id: 'c', filePath: path }, store)
    expect(authorizations).toHaveLength(3)
    await Promise.all(authorizations)
    expect(subscribes).toHaveLength(1)
    expect(acquireFileWatchEntry(path).listeners.size).toBe(3)
    unwatchFile(released, 'a')
    destroyed.emit('destroyed')
    subscribes[0].settle()
    expect(await releasedPending).toEqual({ status: 'unavailable' })
    expect(await destroyedPending).toEqual({ status: 'unavailable' })
    expect(await keptPending).toMatchObject({ status: 'watching', snapshot: { state: 'bound' } })
    expect(getFileWatchCount()).toBe(1)
    expect(subscribes[0].unsubscribe).not.toHaveBeenCalled()
  })
})
