import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it, vi } from 'vitest'
import { getDiskBaselineSignature } from '../../../../shared/file-write/disk-baseline-signature'
import type { FilesystemHandlerContext } from '../filesystem-handler-context'
import { registerFilesystemWriteHandlers } from './filesystem-write-handlers'

const { handlers } = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, args: unknown) => Promise<unknown>>()
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, listener: (event: unknown, args: unknown) => Promise<unknown>) =>
      handlers.set(channel, listener)
  },
  shell: {}
}))
vi.mock('../access/local-file-access-resolution', () => ({
  resolveLocalWriteRequestPath: async (path: string) => path
}))

const dir = mkdtempSync(join(tmpdir(), 'orca-fs-write-deleted-folder-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

registerFilesystemWriteHandlers(
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fs:writeFile reads only the store (stubbed above) and this hook.
  { beforeEditorSave: async () => () => {} } as unknown as FilesystemHandlerContext
)

/** An open a.ts whose src folder was then deleted outside Orca (rm -rf, branch switch, git clean). */
function deletedWithItsFolder(name: string): string {
  const filePath = join(dir, name, 'src', 'lib', 'a.ts')
  mkdirSync(join(dir, name, 'src', 'lib'), { recursive: true })
  writeFileSync(filePath, 'old\n')
  rmSync(join(dir, name, 'src'), { recursive: true })
  return filePath
}

function save(filePath: string, allowMissing: boolean): Promise<unknown> {
  return handlers.get('fs:writeFile')!(null, {
    filePath,
    content: 'mine\n',
    diskPrecondition: { expectedSignature: getDiskBaselineSignature('old\n'), allowMissing }
  })
}

// Recreating only the file worked; with its folder gone too, every save failed with ENOENT.
it('lets an explicit save recreate a file whose folder was deleted', async () => {
  const filePath = deletedWithItsFolder('explicit')

  expect(await save(filePath, true)).toEqual({ ok: true })
  expect(readFileSync(filePath, 'utf8')).toBe('mine\n')
})

it('still never lets an autosave recreate the file or its folder', async () => {
  const filePath = deletedWithItsFolder('autosave')

  expect(await save(filePath, false)).toMatchObject({ ok: false })
  expect(existsSync(join(dir, 'autosave', 'src'))).toBe(false)
})
