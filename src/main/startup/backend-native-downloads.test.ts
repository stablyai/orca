import { EventEmitter } from 'node:events'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const { ipcHandles, showSaveDialog, windowBySender } = vi.hoisted(() => ({
  ipcHandles: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  showSaveDialog: vi.fn(),
  windowBySender: new Map<object, object>()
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
    getAllWindows: () => [],
    getFocusedWindow: () => null
  },
  dialog: { showSaveDialog },
  ipcMain: {
    handle: vi.fn((channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) => {
      ipcHandles.set(channel, listener)
    }),
    removeHandler: vi.fn((channel: string) => {
      ipcHandles.delete(channel)
    }),
    on: vi.fn(),
    off: vi.fn(),
    removeListener: vi.fn(),
    removeAllListeners: vi.fn()
  },
  powerMonitor: { on: vi.fn(), off: vi.fn() },
  powerSaveBlocker: { start: vi.fn(() => 1), stop: vi.fn(), isStarted: vi.fn(() => false) },
  session: { defaultSession: { webRequest: { onBeforeSendHeaders: vi.fn() } } },
  systemPreferences: { subscribeNotification: vi.fn(() => 1), unsubscribeNotification: vi.fn() }
}))

import { createDetachedNativeSettingsProjection } from '../core-desktop/native-settings-projection'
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
  windowBySender.set(sender, { id })
  return { sender, event: { sender } }
}

let root: string
let dispose: (() => void) | null = null

beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'orca-backend-dl-'))
  ipcHandles.clear()
  showSaveDialog.mockReset()
  windowBySender.clear()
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

it('preserves existing files and removes temp files when a backend-mode download is cut off', async () => {
  const outDir = join(root, 'downloads')
  await fs.mkdir(outDir, { recursive: true })
  const existing = join(outDir, 'existing.bin')
  await fs.writeFile(existing, 'OLD-COMPLETE', 'utf8')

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

  for (const [idx, cutoff] of ['close', 'reload', 'cancel', 'dispose'].entries()) {
    const w = makeSender(20 + idx)
    showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: existing })
    const started = await ipcHandles.get('fs:startDownloadedFile')!(w.event, {
      suggestedName: 'existing.bin'
    })
    if (
      typeof started !== 'object' ||
      started === null ||
      !('canceled' in started) ||
      started.canceled !== false ||
      !('transferId' in started) ||
      typeof started.transferId !== 'string'
    ) {
      throw new Error('Expected transferId from fs:startDownloadedFile')
    }
    await ipcHandles.get('fs:appendDownloadedFileChunk')!(w.event, {
      transferId: started.transferId,
      contentBase64: Buffer.from('partial-chunk').toString('base64')
    })

    if (cutoff === 'close') {
      w.sender.emitEvent('destroyed')
    } else if (cutoff === 'reload') {
      w.sender.emitEvent('did-navigate')
    } else if (cutoff === 'cancel') {
      await ipcHandles.get('fs:cancelDownloadedFile')!(w.event, { transferId: started.transferId })
    } else {
      dispose?.()
      dispose = null
    }

    await vi.waitFor(async () => {
      expect(await fs.readdir(outDir)).toEqual(['existing.bin'])
    })
  }
  expect(await fs.readFile(existing, 'utf8')).toBe('OLD-COMPLETE')
})
