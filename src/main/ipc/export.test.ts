import type { IpcMainInvokeEvent } from 'electron'
import type * as fsPromises from 'node:fs/promises'
import { mkdtemp, readFile, readdir, rm, stat, writeFile as realWriteFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { registerExportHandlers } from './export'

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
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sender is only used for renderer-lifetime listeners, which this sender stubs out.
const event = {
  sender: { on: () => {}, removeListener: () => {}, once: () => {} }
} as unknown as IpcMainInvokeEvent

it('gives a new PDF the same permissions as any other new file', async () => {
  const handler = mocks.handlers.get('export:html-to-pdf')
  if (!handler) {
    throw new Error('handler missing')
  }
  const { mode } = await stat(mocks.savePath)
  await rm(mocks.savePath)

  await handler(event, { html: '<p>x</p>', title: 'report' })

  expect((await stat(mocks.savePath)).mode).toBe(mode)
})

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

it('replaces the existing PDF with the full bytes on a successful retry', async () => {
  const handler = mocks.handlers.get('export:html-to-pdf')
  if (!handler) {
    throw new Error('handler missing')
  }
  mocks.failNextWrite = true
  await handler(event, { html: '<p>x</p>', title: 'report' })

  const result = await handler(event, { html: '<p>x</p>', title: 'report' })

  expect(result).toMatchObject({ success: true, filePath: mocks.savePath })
  expect(await readFile(mocks.savePath, 'utf8')).toBe('%PDF-new-content')
  expect(await readdir(dir)).toEqual(['report.pdf'])
})
