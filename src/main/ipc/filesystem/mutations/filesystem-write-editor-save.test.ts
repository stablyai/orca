import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it, vi } from 'vitest'
import type { IpcHandleListener, IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import type { FilesystemHandlerContext } from '../filesystem-handler-context'
import { registerFilesystemWriteHandlers } from './filesystem-write-handlers'

const handlers = new Map<string, IpcHandleListener>()
const ipc: IpcHandleRegistrar = {
  handle: (channel, listener) => {
    handlers.set(channel, listener)
  }
}
vi.mock('../access/local-file-access-resolution', () => ({
  resolveLocalWriteRequestPath: async (path: string) => path
}))

const dir = mkdtempSync(join(tmpdir(), 'orca-fs-write-save-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

it('hands a local save to what records it only once the write lands', async () => {
  const path = join(dir, 'MEMORY.md')
  writeFileSync(path, 'old\n')
  const recorded: string[] = []
  const beforeEditorSave = vi.fn(async () => (saved: string) => void recorded.push(saved))
  registerFilesystemWriteHandlers(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fs:writeFile reads only the store (stubbed above) and this hook.
    { beforeEditorSave } as unknown as FilesystemHandlerContext,
    ipc
  )
  const save = (content: string, expectedSignature?: string) =>
    handlers.get('fs:writeFile')!(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fs:writeFile ignores event.
      null as never,
      {
        filePath: path,
        content,
        ...(expectedSignature ? { diskPrecondition: { expectedSignature } } : {})
      }
    )

  expect(await save('new\n')).toEqual({ ok: true })
  expect(beforeEditorSave).toHaveBeenCalledWith(path)
  expect(recorded).toEqual(['new\n'])

  expect(await save('newer\n', 'not-the-file')).toMatchObject({ ok: false })
  expect(readFileSync(path, 'utf8')).toBe('new\n')
  expect(recorded).toEqual(['new\n'])
})
