import { EventEmitter } from 'node:events'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IpcMainInvokeEvent, WebContents } from 'electron'
import { expect, it, vi } from 'vitest'
import type { IpcHandleListener } from './lazy-ipc-handle-group'

const native = vi.hoisted(() => ({ folder: '', destination: '' }))

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    app: { getPath: () => native.folder },
    ipcMain: {},
    dialog: {
      showSaveDialog: async () => ({ canceled: false, filePath: native.destination })
    },
    BrowserWindow: class {
      static fromWebContents() {
        return null
      }
      webContents = Object.assign(new EventEmitter(), {
        mainFrame: { executeJavaScript: async () => undefined },
        printToPDF: async () => Buffer.from('%PDF-complete')
      })
      async loadFile() {
        this.webContents.emit('did-finish-load')
      }
      isDestroyed() {
        return false
      }
      destroy() {}
    }
  }
})

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof FsPromises>()
  return { ...fs, writeFile: vi.fn(fs.writeFile) }
})

import { writeFile } from 'node:fs/promises'
import { registerExportHandlers } from './export'

it('keeps the previous PDF when saving its replacement fails after a partial write', async () => {
  const fs = await vi.importActual<typeof FsPromises>('node:fs/promises')
  native.folder = await fs.mkdtemp(join(tmpdir(), 'orca-pdf-save-'))
  native.destination = join(native.folder, 'report.pdf')
  const handlers = new Map<string, IpcHandleListener>()
  registerExportHandlers({ handle: (channel, listener) => handlers.set(channel, listener) })
  const exportPdf = handlers.get('export:html-to-pdf')!
  const event = { sender: new EventEmitter() as WebContents } as IpcMainInvokeEvent
  try {
    await fs.writeFile(native.destination, '%PDF-original')
    vi.mocked(writeFile).mockImplementation(async (path, data, options) => {
      if (Buffer.isBuffer(data)) {
        await fs.writeFile(path, '%PDF-partial')
        throw Object.assign(new Error('No space left on device'), { code: 'ENOSPC' })
      }
      await fs.writeFile(path, data, options)
    })

    expect(await exportPdf(event, { html: '<p>Report</p>', title: 'report' })).toEqual({
      success: false,
      error: 'No space left on device'
    })
    expect(await fs.readFile(native.destination, 'utf8')).toBe('%PDF-original')
    expect(await fs.readdir(native.folder)).toEqual(['report.pdf'])

    vi.mocked(writeFile).mockImplementation(fs.writeFile)
    expect(await exportPdf(event, { html: '<p>Report</p>', title: 'report' })).toEqual({
      success: true,
      filePath: native.destination
    })
    expect(await fs.readFile(native.destination, 'utf8')).toBe('%PDF-complete')
    expect(await fs.readdir(native.folder)).toEqual(['report.pdf'])
  } finally {
    vi.mocked(writeFile).mockImplementation(fs.writeFile)
    await fs.rm(native.folder, { recursive: true, force: true })
  }
})
