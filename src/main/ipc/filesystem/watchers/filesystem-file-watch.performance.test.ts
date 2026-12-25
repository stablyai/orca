import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import type * as fsPromises from 'node:fs/promises'
import { realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { WebContents } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  WatcherProcessCallback,
  WatcherProcessHooks
} from '../../../filesystem/watcher-process/parcel-watcher-process-subscription'
import { countIo } from '../../../../shared/testing/operation-count.test-support'

type FakeWatch = {
  dir: string
  callback: WatcherProcessCallback
  hooks: WatcherProcessHooks
  unsubscribe: ReturnType<typeof vi.fn>
  settle: () => void
}
const subscribes: FakeWatch[] = []
// Held subscribes model a helper still arming the watch.
let holdSubscribes = false
let holdStat: Promise<void> | undefined
let heldStatDone: Promise<unknown> | undefined

// Counted at the module seam: the bun pool does not rebind named fs imports to countIo's spies.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof fsPromises>()
  const { wrapIo } = await import('../../../../shared/testing/operation-count.test-support')
  const rawStat = actual.stat
  const stat = wrapIo('fs', (...args: Parameters<typeof rawStat>) => {
    const wait = holdStat
    holdStat = undefined
    return wait ? (heldStatDone = wait.then(() => rawStat(...args))) : rawStat(...args)
  })
  return { ...actual, stat, realpath: wrapIo('fs', actual.realpath) }
})
vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
vi.mock('../access/local-file-access-resolution', () => ({
  resolveLocalFileRequestPath: (path: string) => Promise.resolve(path)
}))
vi.mock('../../../wsl/filesystem/wsl-unc-access-gate', () => ({
  guardWslUncPathAccess: <T>(_path: string, access: () => Promise<T>) => access()
}))
vi.mock('../watcher-process/parcel-watcher-process', () => ({
  subscribeViaWatcherProcess: (
    dir: string,
    callback: WatcherProcessCallback,
    _opts: unknown,
    hooks: WatcherProcessHooks
  ) =>
    new Promise((resolve, reject) => {
      const unsubscribe = vi.fn(() => Promise.resolve())
      const watch: FakeWatch = {
        dir,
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
const { getFileWatchCount } = await import('./filesystem-file-watch-entry')

type FakeSender = WebContents & { sent: unknown[]; emit: (event: string) => void }

let nextSenderId = 1
function fakeSender(): FakeSender {
  const listeners = new Map<string, Set<() => void>>()
  const sent: unknown[] = []
  const sender = {
    id: nextSenderId++,
    sent,
    isDestroyed: () => false,
    send: (_channel: string, payload: unknown) => sent.push(payload),
    on: (event: string, listener: () => void) => {
      const set = listeners.get(event) ?? new Set()
      set.add(listener)
      listeners.set(event, set)
      return sender
    },
    removeListener: (event: string, listener: () => void) => {
      listeners.get(event)?.delete(listener)
      return sender
    },
    emit: (event: string) => listeners.get(event)?.forEach((listener) => listener())
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the owner only uses id, isDestroyed, send, on and removeListener.
  return sender as unknown as FakeSender
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: authorization is mocked above, so the store is never read.
const store = {} as never
let dir: string
let io: ReturnType<typeof countIo>

beforeEach(async () => {
  dir = await realpath(mkdtempSync(join(tmpdir(), 'file-watch-')))
  subscribes.length = 0
  holdSubscribes = false
  holdStat = heldStatDone = undefined
  io = countIo()
})

afterEach(() => {
  io.restore()
  closeAllFileWatches()
  vi.useRealTimers()
  rmSync(dir, { recursive: true, force: true })
})

function file(name: string, content = 'one'): string {
  const path = join(dir, name)
  writeFileSync(path, content)
  return path
}

describe('file watch owner', () => {
  it('watches only the visible file among 201 open ones, with one stat for the reply', async () => {
    const paths = Array.from({ length: 201 }, (_, index) => file(`f${index}.txt`))
    const sender = fakeSender()
    const before = io.read()
    const result = await watchFile(sender, { id: 'visible', filePath: paths[0] }, store)
    expect(result).toMatchObject({ status: 'watching', snapshot: { state: 'bound' } })
    expect(subscribes).toHaveLength(1)
    expect(getFileWatchCount()).toBe(1)
    // One realpath, one stat taken after the watch armed.
    expect(io.delta(before).fs).toBe(2)
  })

  it('shares one watch across 2 windows x 2 splits and sends once per window per change', async () => {
    const path = file('shared.txt')
    const windows = [fakeSender(), fakeSender()]
    await Promise.all(
      windows.flatMap((sender) =>
        ['left', 'right'].map((split) => watchFile(sender, { id: split, filePath: path }, store))
      )
    )
    expect(subscribes).toHaveLength(1)
    const [watch] = subscribes
    const tmp = join(dir, 'shared.tmp')
    for (const save of [
      // A new length: coarse file timestamps can repeat for a same-size rewrite.
      () => writeFileSync(path, 'two more'),
      () => (writeFileSync(tmp, 'three'), renameSync(tmp, path)),
      () => (writeFileSync(tmp, 'four!'), renameSync(tmp, path))
    ]) {
      windows.forEach((sender) => (sender.sent.length = 0))
      save()
      const before = io.read()
      watch.callback(null, [{ type: 'update', path }])
      await vi.waitFor(() => expect(windows.map((sender) => sender.sent.length)).toEqual([1, 1]))
      expect(io.delta(before).fs).toBe(1)
      expect(windows[0].sent[0]).toMatchObject({ filePath: path, kind: 'update' })
    }
    // Sibling writes reach main as no events: nothing to stat or send.
    const before = io.read()
    for (let index = 0; index < 1_000; index++) {
      writeFileSync(join(dir, 'sibling.txt'), String(index))
    }
    expect(io.delta(before).fs).toBe(0)
    expect(subscribes).toHaveLength(1)
  })

  it.each([20, 200])(
    'costs one watch and two stats for %i splits and a burst of as many helper events',
    async (count) => {
      const path = file('burst.txt')
      const windows = [fakeSender(), fakeSender()]
      const ids = Array.from({ length: count }, (_, index) => `split-${index}`)
      await Promise.all(
        ids.map((id, index) => watchFile(windows[index % 2], { id, filePath: path }, store))
      )
      expect(subscribes).toHaveLength(1)
      const [watch] = subscribes
      const burst = (): void => ids.forEach(() => watch.callback(null, [{ type: 'update', path }]))
      writeFileSync(path, 'changed')
      const before = io.read()
      burst()
      // One stat for the first event, one more for everything that arrived during it.
      await vi.waitFor(() => expect(io.delta(before).fs).toBe(2))
      expect(windows.map((sender) => sender.sent.length)).toEqual([1, 1])
      // Events with nothing changed on disk are checked and not sent.
      burst()
      await vi.waitFor(() => expect(io.delta(before).fs).toBe(4))
      ids.forEach((id, index) => unwatchFile(windows[index % 2], id))
      expect(io.delta(before).fs).toBe(4)
      expect(windows.map((sender) => sender.sent.length)).toEqual([1, 1])
      expect(subscribes).toHaveLength(1)
      expect(watch.unsubscribe).toHaveBeenCalledTimes(1)
      expect(getFileWatchCount()).toBe(0)
    }
  )

  it('leaves no watch, timer or listener after hide, close and window loss', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const path = file('closed.txt')
    const [first, second] = [fakeSender(), fakeSender()]
    await watchFile(first, { id: 'a', filePath: path }, store)
    await watchFile(first, { id: 'b', filePath: path }, store)
    await watchFile(second, { id: 'c', filePath: path }, store)
    expect(vi.getTimerCount()).toBe(0)
    unwatchFile(first, 'a')
    unwatchFile(first, 'b')
    expect(getFileWatchCount()).toBe(1)
    second.emit('destroyed')
    expect(getFileWatchCount()).toBe(0)
    expect(subscribes[0].unsubscribe).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)

    // Release while authorizing: never subscribes.
    const cancelled = watchFile(first, { id: 'd', filePath: path }, store)
    unwatchFile(first, 'd')
    expect(await cancelled).toEqual({ status: 'unavailable' })
    // Hide while the helper arms the watch: the subscribe is aborted, not left behind.
    holdSubscribes = true
    const hidden = watchFile(first, { id: 'e', filePath: path }, store)
    await vi.waitFor(() => expect(subscribes).toHaveLength(2))
    unwatchFile(first, 'e')
    expect(await hidden).toEqual({ status: 'unavailable' })
    expect(subscribes[1].hooks.signal?.aborted).toBe(true)
    expect(getFileWatchCount()).toBe(0)
  })

  it('polls only while the file is missing and watches it again when it returns', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const path = file('gone.txt')
    const sender = fakeSender()
    await watchFile(sender, { id: 'a', filePath: path }, store)
    rmSync(path)
    subscribes[0].callback(null, [{ type: 'delete', path }])
    subscribes[0].hooks.onTerminalError?.(new Error('File watcher root was deleted'))
    await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1))
    expect(sender.sent).toEqual([
      { filePath: path, kind: 'delete', snapshot: { state: 'missing' } }
    ])
    writeFileSync(path, 'back')
    await vi.advanceTimersByTimeAsync(5_000)
    await vi.waitFor(() => expect(sender.sent).toHaveLength(2))
    expect(subscribes).toHaveLength(2)
    expect(sender.sent[1]).toMatchObject({ kind: 'update', snapshot: { state: 'bound' } })
    expect(vi.getTimerCount()).toBe(0)
    unwatchFile(sender, 'a')
    expect(getFileWatchCount()).toBe(0)
  })

  it('re-checks once when the helper is replaced and sees a write made before the watch armed', async () => {
    const path = file('replaced.txt')
    const sender = fakeSender()
    holdSubscribes = true
    const reply = watchFile(sender, { id: 'a', filePath: path }, store)
    await vi.waitFor(() => expect(subscribes).toHaveLength(1))
    writeFileSync(path, 'written before armed')
    const [watch] = subscribes
    watch.settle()
    const { snapshot } = await reply
    expect(snapshot).toMatchObject({ stamp: expect.stringMatching(/^20:/) })
    writeFileSync(path, 'missed while replaced')
    const before = io.read()
    watch.hooks.onInterruption?.()
    await vi.waitFor(() => expect(sender.sent).toHaveLength(1))
    expect(io.delta(before).fs).toBe(1)
  })

  it('looks once per rescan the helper asks for while OS events are stalled', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const path = file('stalled.txt')
    const sender = fakeSender()
    await watchFile(sender, { id: 'a', filePath: path }, store)
    writeFileSync(path, 'written during the stall')
    const before = io.read()
    subscribes[0].hooks.onOverflow?.()
    await vi.waitFor(() => expect(sender.sent).toHaveLength(1))
    expect(sender.sent[0]).toMatchObject({ kind: 'update', snapshot: { state: 'bound' } })
    expect(io.delta(before).fs).toBe(1)
    renameSync(file('stalled.tmp', 'replaced during stall'), path)
    subscribes[0].hooks.onOverflow?.()
    await vi.waitFor(() => expect(sender.sent).toHaveLength(2))
    expect([subscribes.length, subscribes[0].unsubscribe.mock.calls.length]).toEqual([2, 1])
    rmSync(path)
    subscribes[1].hooks.onOverflow?.()
    await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1))
    expect(subscribes[1].unsubscribe).toHaveBeenCalledTimes(1)
    expect(sender.sent[2]).toMatchObject({ kind: 'delete', snapshot: { state: 'missing' } })
    writeFileSync(path, 'back')
    await vi.advanceTimersByTimeAsync(5_000)
    await vi.waitFor(() => expect([sender.sent.length, subscribes.length]).toEqual([4, 3]))
  })

  it('fences concurrent onTerminalError and onOverflow recovery so no subscription leaks', async () => {
    const [path, sender] = [file('race.txt'), fakeSender()]
    await watchFile(sender, { id: 'a', filePath: path }, store)
    renameSync(file('race.tmp', 'replaced'), path)
    subscribes[0].hooks.onOverflow?.()
    let releaseStat!: () => void
    holdStat = new Promise<void>((resolve) => (releaseStat = resolve))
    subscribes[0].hooks.onTerminalError?.(new Error('File watcher root was deleted'))
    await vi.waitFor(() => expect([subscribes.length, sender.sent.length]).toEqual([2, 1]))
    releaseStat()
    await heldStatDone
      ?.then(() => undefined)
      .then(() => undefined)
      .then(() => undefined)
    unwatchFile(sender, 'a')
    expect([subscribes.length, subscribes[1].unsubscribe.mock.calls.length]).toEqual([2, 1])
  })
})
