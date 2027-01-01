import type { IpcMainInvokeEvent } from 'electron'
import type * as fsPromises from 'node:fs/promises'
import { mkdtemp, readFile, readdir, rm, writeFile as realWriteFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { registerExportHandlers } from './export'
import { registerAppWindow, resetAppWindowRegistryForTests } from '../window/app-window-registry'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: IpcMainInvokeEvent, args: unknown) => Promise<unknown>>(),
  savePath: '',
  failNextWrite: false
}))

vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: () => null },
  dialog: {
    showSaveDialog: async () => ({ canceled: false, filePath: mocks.savePath })
  },
  ipcMain: {
    handle: (
      channel: string,
      handler: (event: IpcMainInvokeEvent, args: unknown) => Promise<unknown>
    ) => mocks.handlers.set(channel, handler),
    removeHandler: () => {}
  }
}))

vi.mock('../lib/html-to-pdf', () => ({
  ExportTimeoutError: class extends Error {},
  htmlToPdf: async () => Buffer.from('%PDF-new-content')
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof fsPromises>()
  return {
    ...actual,
    writeFile: async (
      path: Parameters<typeof actual.writeFile>[0],
      data: string | Buffer,
      options?: Parameters<typeof actual.writeFile>[2]
    ) => {
      if (mocks.failNextWrite) {
        mocks.failNextWrite = false
        await actual.writeFile(path, Buffer.from(data).subarray(0, 5), options)
        throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })
      }
      return actual.writeFile(path, data, options)
    }
  }
})

let dir: string

beforeEach(async () => {
  mocks.handlers.clear()
  dir = await mkdtemp(join(tmpdir(), 'export-pdf-'))
  mocks.savePath = join(dir, 'report.pdf')
  await realWriteFile(mocks.savePath, '%PDF-original')
  registerExportHandlers()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: registerAppWindow reads only webContents, isDestroyed, and once/on listeners.
  registerAppWindow(
    {
      webContents: sender,
      isDestroyed: () => false,
      on: () => {},
      once: () => {},
      removeListener: () => {}
    } as unknown as Electron.BrowserWindow,
    { kind: 'main', restore: 'none' }
  )
})

afterEach(async () => {
  resetAppWindowRegistryForTests()
  await rm(dir, { recursive: true, force: true })
})

const mainFrame = {}
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sender stubs only the WebContents members used by export and sender-trust checks.
const sender = {
  id: 1,
  isDestroyed: () => false,
  getType: () => 'window',
  getURL: () => 'app://orca',
  mainFrame,
  on: () => {},
  removeListener: () => {},
  once: () => {}
} as unknown as Electron.WebContents
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sender and senderFrame represent a registered full-trust main-frame IPC call.
const event = { sender, senderFrame: mainFrame } as unknown as IpcMainInvokeEvent

it('keeps the existing PDF when a replacement write fails partway', async () => {
  const handler = mocks.handlers.get('export:html-to-pdf')
  if (!handler) {
    throw new Error('handler missing')
  }
  mocks.failNextWrite = true

  const result = await handler(event, { html: '<p>x</p>', title: 'report' })

  expect(result).toMatchObject({ success: false })
  expect(await readFile(mocks.savePath, 'utf8')).toBe('%PDF-original')
  expect(await readdir(dir)).toEqual(['report.pdf'])
})

it('refuses to export for guests and subframes', async () => {
  const handler = mocks.handlers.get('export:html-to-pdf')
  const untrusted = [
    { sender: { ...sender, id: 99, getType: () => 'webview' }, senderFrame: mainFrame },
    { sender, senderFrame: {} }
  ]
  for (const from of untrusted) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the trust check reads only sender and senderFrame.
    const result = await handler?.(from as unknown as IpcMainInvokeEvent, {
      html: '<p>x</p>',
      title: 'report'
    })
    expect(result).toMatchObject({ success: false })
  }
  expect(await readFile(mocks.savePath, 'utf8')).toBe('%PDF-original')
})
