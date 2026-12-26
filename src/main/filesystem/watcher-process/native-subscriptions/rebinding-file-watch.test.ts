import { EventEmitter } from 'node:events'
import type * as Fs from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { statMock, watchMock } = vi.hoisted(() => ({
  statMock: vi.fn(),
  watchMock: vi.fn()
}))

vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof FsPromises>()),
  stat: statMock
}))

vi.mock('node:fs', async (importOriginal) => ({
  ...(await importOriginal<typeof Fs>()),
  watch: watchMock
}))

import { watchFileAcrossReplacement, watchFileAcrossReplacementAsync } from './rebinding-file-watch'

const SNAPSHOT = {
  ino: 11n,
  dev: 2n,
  birthtimeNs: 3n,
  size: 4n,
  mtimeNs: 5n,
  ctimeNs: 6n
}

type FakeWatcher = EventEmitter & { close: () => void; listener?: () => void }

function fakeWatcher(): FakeWatcher {
  const watcher = new EventEmitter()
  return Object.assign(watcher, { close: () => watcher.emit('close') })
}

function errorWithCode(message: string, code: string): Error {
  return Object.assign(new Error(message), { code })
}

afterEach(() => {
  statMock.mockReset()
  watchMock.mockReset()
})

describe('watchFileAcrossReplacementAsync', () => {
  it('reports an unreadable file so the caller can schedule recovery', async () => {
    const unreadable = errorWithCode('permission denied', 'EACCES')
    statMock.mockRejectedValue(unreadable)
    const onChange = vi.fn()
    const onError = vi.fn()
    const watch = watchFileAcrossReplacementAsync('/tmp/settings.json', onChange, onError)
    try {
      await vi.waitFor(() => expect(onError).toHaveBeenCalledWith(unreadable))
      expect(onChange).not.toHaveBeenCalled()
      expect(watch.isBound()).toBe(false)
    } finally {
      await watch.close()
    }
  })

  it('reports a path that disappears between stat and watch bind', async () => {
    statMock.mockResolvedValue(SNAPSHOT)
    watchMock.mockImplementation(() => {
      throw errorWithCode('missing', 'ENOENT')
    })
    const onError = vi.fn()
    const watch = watchFileAcrossReplacementAsync('/tmp/settings.json', vi.fn(), onError)
    try {
      await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(1))
      expect(watch.isBound()).toBe(false)
    } finally {
      await watch.close()
    }
  })

  it('reports an unreadable stat after a native event already unbound the watcher', async () => {
    const unreadable = errorWithCode('I/O error', 'EIO')
    statMock.mockResolvedValueOnce(SNAPSHOT).mockRejectedValue(unreadable)
    const nativeWatcher = fakeWatcher()
    watchMock.mockImplementation((_path: string, _options: unknown, listener: () => void) => {
      nativeWatcher.listener = listener
      return nativeWatcher
    })
    const onError = vi.fn()
    const watch = watchFileAcrossReplacementAsync('/tmp/settings.json', vi.fn(), onError)
    try {
      await vi.waitFor(() => expect(watch.isBound()).toBe(true))
      nativeWatcher.listener?.()
      await vi.waitFor(() => expect(onError).toHaveBeenCalledWith(unreadable), { timeout: 1_000 })
      expect(watch.isBound()).toBe(false)
    } finally {
      await watch.close()
    }
  })

  it('keeps recovery notifications scoped to the async watcher', async () => {
    const unreadable = errorWithCode('permission denied', 'EACCES')
    statMock.mockRejectedValue(unreadable)
    const onError = vi.fn()
    const watch = watchFileAcrossReplacement('/tmp/settings.json', vi.fn(), onError, {
      deferInitialBind: true
    })
    try {
      await watch.refresh()
      expect(onError).not.toHaveBeenCalled()
      expect(watch.isBound()).toBe(false)
    } finally {
      await watch.close()
    }
  })
})
