import { EventEmitter } from 'node:events'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { ipcHandles, showSaveDialog, windowBySender, storeCtorSpy } = vi.hoisted(() => ({
  ipcHandles: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  showSaveDialog: vi.fn(),
  windowBySender: new Map<object, object>(),
  storeCtorSpy: vi.fn()
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (name: string) => join(tmpdir(), `orca-native-dl-${name}`),
    getAppPath: () => process.cwd(),
    getVersion: () => '1.0.0-test',
    on: vi.fn(),
    once: vi.fn(),
    removeListener: vi.fn(),
    quit: vi.fn()
  },
  BrowserWindow: {
    fromWebContents: (sender: object) => windowBySender.get(sender) ?? null,
    getAllWindows: () => []
  },
  dialog: { showSaveDialog },
  ipcMain: {
    handle: vi.fn((channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) => {
      if (ipcHandles.has(channel)) {
        throw new Error(`Duplicate ipcMain.handle registration for ${channel}`)
      }
      ipcHandles.set(channel, listener)
    }),
    removeHandler: vi.fn((channel: string) => {
      ipcHandles.delete(channel)
    }),
    on: vi.fn(),
    removeAllListeners: vi.fn()
  },
  powerMonitor: { on: vi.fn(), off: vi.fn() },
  powerSaveBlocker: { start: vi.fn(() => 1), stop: vi.fn(), isStarted: vi.fn(() => false) },
  systemPreferences: { subscribeNotification: vi.fn(() => 1), unsubscribeNotification: vi.fn() }
}))

vi.mock('../persistence/loading-store/store', () => ({
  Store: class {
    constructor() {
      storeCtorSpy()
      throw new Error('Store must never open on Electron main in backend mode')
    }
  }
}))

import { FILESYSTEM_DOWNLOAD_CHANNELS } from '../../shared/backend/backend-filesystem-ipc-channels'
import { createDetachedNativeSettingsProjection } from '../core-desktop/native-settings-projection'
import { SshHostNotServedError } from '../providers/ssh-host-not-served-error'
import { registerBackendNativeIpc } from './backend-native-ipc'

function makeSender(id: number) {
  const emitter = new EventEmitter()
  let destroyed = false
  const sender = {
    id,
    isDestroyed: () => destroyed,
    on: emitter.on.bind(emitter),
    once: emitter.once.bind(emitter),
    off: emitter.off.bind(emitter),
    removeListener: emitter.removeListener.bind(emitter),
    emitEvent: (ev: 'destroyed' | 'did-navigate') => {
      if (ev === 'destroyed') {
        destroyed = true
      }
      emitter.emit(ev)
    }
  }
  const win = { id }
  windowBySender.set(sender, win)
  return { sender, win, event: { sender } }
}

describe('backend-mode main-owned downloads', () => {
  let root: string
  let dispose: (() => void) | null = null

  beforeEach(async () => {
    root = await fs.mkdtemp(join(tmpdir(), 'orca-backend-dl-'))
    ipcHandles.clear()
    showSaveDialog.mockReset()
    windowBySender.clear()
    storeCtorSpy.mockClear()
    const userData = join(root, 'userdata')
    await fs.mkdir(userData, { recursive: true })
    dispose = registerBackendNativeIpc({
      nativeSettings: createDetachedNativeSettingsProjection(root),
      canonicalUserDataPath: userData,
      profileUserDataPath: userData,
      homePath: root
    })
  })

  afterEach(async () => {
    dispose?.()
    dispose = null
    await fs.rm(root, { recursive: true, force: true })
  })

  it('registers all 6 download channels lazily on main without Store and attaches save dialogs to the asking window', async () => {
    expect(storeCtorSpy).not.toHaveBeenCalled()
    for (const ch of FILESYSTEM_DOWNLOAD_CHANNELS) {
      expect(ipcHandles.has(ch)).toBe(true)
    }

    const w1 = makeSender(1)
    const w2 = makeSender(2)
    await expect(
      ipcHandles.get('fs:downloadFile')!(w1.event, { filePath: '/a', connectionId: 'ssh-1' })
    ).rejects.toBeInstanceOf(SshHostNotServedError)

    // Cancel leaves nothing on disk; two concurrent dialogs attach to their own parent windows.
    const dest1 = join(root, 'one.txt')
    const dest2 = join(root, 'two.txt')
    const d1 = Promise.withResolvers<{ canceled: boolean; filePath?: string }>()
    const d2 = Promise.withResolvers<{ canceled: boolean; filePath?: string }>()
    showSaveDialog.mockReturnValueOnce(d1.promise).mockReturnValueOnce(d2.promise)
    const p1 = ipcHandles.get('fs:saveDownloadedFile')!(w1.event, {
      suggestedName: 'one.txt',
      content: 'first'
    })
    const p2 = ipcHandles.get('fs:saveDownloadedFile')!(w2.event, {
      suggestedName: 'two.txt',
      content: 'second'
    })
    await vi.waitFor(() => expect(showSaveDialog).toHaveBeenCalledTimes(2))
    expect(showSaveDialog.mock.calls[0]).toEqual([w1.win, { defaultPath: 'one.txt' }])
    expect(showSaveDialog.mock.calls[1]).toEqual([w2.win, { defaultPath: 'two.txt' }])

    d1.resolve({ canceled: true })
    d2.resolve({ canceled: false, filePath: dest2 })
    expect(await p1).toEqual({ canceled: true })
    expect(await p2).toEqual({ canceled: false, destinationPath: dest2 })
    await expect(fs.stat(dest1)).rejects.toThrow()
    expect(await fs.readFile(dest2, 'utf8')).toBe('second')
    expect(storeCtorSpy).not.toHaveBeenCalled()
  })

  it('leaves no partial final file or stray temp file on window close, reload, cancel, or dispose', async () => {
    const outDir = join(root, 'downloads')
    await fs.mkdir(outDir, { recursive: true })
    const existing = join(outDir, 'existing.bin')
    await fs.writeFile(existing, 'OLD-COMPLETE', 'utf8')

    // 1. Window closes while save dialog is open -> canceled, nothing written.
    const wDialog = makeSender(10)
    const pendingDialog = Promise.withResolvers<{ canceled: boolean; filePath?: string }>()
    showSaveDialog.mockReturnValueOnce(pendingDialog.promise)
    const startedWhileClosing = ipcHandles.get('fs:startDownloadedFile')!(wDialog.event, {
      suggestedName: 'existing.bin'
    })
    await vi.waitFor(() => expect(showSaveDialog).toHaveBeenCalledTimes(1))
    wDialog.sender.emitEvent('destroyed')
    pendingDialog.resolve({ canceled: false, filePath: existing })
    expect(await startedWhileClosing).toEqual({ canceled: true })
    expect(await fs.readFile(existing, 'utf8')).toBe('OLD-COMPLETE')
    expect(await fs.readdir(outDir)).toEqual(['existing.bin'])

    // 2. Window close, reload, cancel, and dispose mid-chunked-download each clean up temp files and keep destination intact.
    const expectTransferId = (value: unknown): string => {
      if (
        typeof value !== 'object' ||
        value === null ||
        !('canceled' in value) ||
        value.canceled !== false ||
        !('transferId' in value) ||
        typeof value.transferId !== 'string'
      ) {
        throw new Error(`Expected active download start result, got ${JSON.stringify(value)}`)
      }
      return value.transferId
    }
    for (const [idx, cutoff] of ['close', 'reload', 'cancel', 'dispose'].entries()) {
      const w = makeSender(20 + idx)
      const target = join(outDir, `${cutoff}.bin`)
      showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: target })
      const transferId = expectTransferId(
        await ipcHandles.get('fs:startDownloadedFile')!(w.event, {
          suggestedName: `${cutoff}.bin`
        })
      )
      await ipcHandles.get('fs:appendDownloadedFileChunk')!(w.event, {
        transferId,
        contentBase64: Buffer.from('partial-chunk').toString('base64')
      })

      if (cutoff === 'close') {
        w.sender.emitEvent('destroyed')
      } else if (cutoff === 'reload') {
        w.sender.emitEvent('did-navigate')
      } else if (cutoff === 'cancel') {
        await ipcHandles.get('fs:cancelDownloadedFile')!(w.event, { transferId })
      } else {
        dispose?.()
        dispose = null
      }

      await vi.waitFor(async () => {
        expect(await fs.readdir(outDir)).toEqual(['existing.bin'])
      })
    }
    expect(await fs.readFile(existing, 'utf8')).toBe('OLD-COMPLETE')

    // 3. Disk full (ENOSPC) mid-write -> error returned, temp cleaned up on cancel, existing file intact.
    dispose = registerBackendNativeIpc({
      nativeSettings: createDetachedNativeSettingsProjection(root),
      canonicalUserDataPath: join(root, 'userdata'),
      profileUserDataPath: join(root, 'userdata'),
      homePath: root
    })
    const wFull = makeSender(30)
    showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: existing })
    const fullTransferId = expectTransferId(
      await ipcHandles.get('fs:startDownloadedFile')!(wFull.event, {
        suggestedName: 'existing.bin'
      })
    )
    const fakeEnospc = Object.assign(new Error('ENOSPC: no space left on device'), {
      code: 'ENOSPC'
    })
    const openSpy = vi.spyOn(fs, 'writeFile').mockRejectedValueOnce(fakeEnospc)
    showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: join(outDir, 'full.bin') })
    await expect(
      ipcHandles.get('fs:saveDownloadedFile')!(wFull.event, {
        suggestedName: 'full.bin',
        content: 'payload'
      })
    ).rejects.toThrow('ENOSPC')
    openSpy.mockRestore()
    await ipcHandles.get('fs:cancelDownloadedFile')!(wFull.event, { transferId: fullTransferId })
    expect(await fs.readdir(outDir)).toEqual(['existing.bin'])
    expect(await fs.readFile(existing, 'utf8')).toBe('OLD-COMPLETE')
  })
})
