import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, expect, it, vi } from 'vitest'
import { getDiskBaselineSignature } from '#shared/file-write/disk-baseline-signature'
import type { IpcHandleListener, IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import type { FilesystemHandlerContext } from '../filesystem-handler-context'
import type * as ProcessHost from '@orca/process-host'
import { registerFilesystemWriteHandlers } from './filesystem-write-handlers'

const handlers = new Map<string, IpcHandleListener>()
const ipc: IpcHandleRegistrar = {
  handle: (channel, listener) => {
    handlers.set(channel, listener)
  }
}
const touched = vi.hoisted((): string[] => [])
vi.mock('../../../filesystem/access/local-file-access-resolution', () => ({
  resolveLocalWriteRequestPath: async (path: string) => path,
  resolveDesktopAuthorizedPath: async (path: string) => {
    touched.push(`resolve ${path}`)
    return path.replace('C:\\linked', '\\\\wsl.localhost\\Ubuntu\\home')
  }
}))
vi.mock('@orca/process-host', async (importOriginal) => ({
  ...(await importOriginal<typeof ProcessHost>()),
  runProcess: async (spec: { args: string[] }) => {
    touched.push(spec.args.slice(-4).join(' '))
    return { code: 0, signal: null, stdout: '', stderr: '' }
  }
}))

const dir = mkdtempSync(join(tmpdir(), 'orca-fs-write-deleted-folder-'))
afterEach(() => vi.restoreAllMocks())
afterAll(() => rmSync(dir, { recursive: true, force: true }))

registerFilesystemWriteHandlers(
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fs:writeFile reads only the store (stubbed above) and this hook.
  { beforeEditorSave: async () => () => {} } as unknown as FilesystemHandlerContext,
  ipc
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
  return Promise.resolve(
    handlers.get('fs:writeFile')!(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fs:writeFile ignores event.
      null as never,
      {
        filePath,
        content: 'mine\n',
        diskPrecondition: { expectedSignature: getDiskBaselineSignature('old\n'), allowMissing }
      }
    )
  )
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

it('deletes nothing inside a WSL distro, nor touches it, before the user agreed', async () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  const remove = async (targetPath: string, permanent?: boolean): Promise<unknown> =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fs:deletePath ignores event.
    handlers.get('fs:deletePath')!(null as never, { targetPath, recursive: true, permanent })
  for (const share of ['\\\\wsl.localhost\\Ubuntu', '\\\\wsl$\\Ubuntu']) {
    await expect(remove(`${share}\\home\\lib`)).rejects.toThrow('WSL has no Recycle Bin')
  }
  expect(touched).toEqual([])
  await expect(remove('C:\\linked\\lib')).rejects.toThrow('WSL has no Recycle Bin')
  expect(touched).toEqual(['resolve C:\\linked\\lib'])

  await remove('\\\\wsl.localhost\\Ubuntu\\home\\lib', true)
  expect(touched.at(-1)).toBe('rm -rf -- /home/lib')
})
