import { EventEmitter } from 'node:events'
import { lstat, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { registerFilesystemMutationHandlers } from '../filesystem/mutations/filesystem-mutations'
import { RUNTIME_UPLOAD_SLICE_BYTES } from './runtime-upload-file-stream'
import { cancelRuntimeUpload, trackRuntimeUpload } from './runtime-upload-tracking'

const { callRuntimeEnvironment } = vi.hoisted(() => ({ callRuntimeEnvironment: vi.fn() }))
vi.mock('../../runtime/environments/requests/runtime-environment-transport-routing', () => ({
  callRuntimeEnvironment
}))
vi.mock('#shared/remote-runtime/host-store/runtime-environment-store', () => ({
  resolveEnvironment: (_userDataPath: string, selector: string) => ({ id: selector })
}))

const sender = (id: number) => ({ id, send: () => {}, isDestroyed: () => false })

it('cancels only the starting window’s running upload and never remembers a cancel', () => {
  const upload = trackRuntimeUpload(sender(1), 'upload-a')
  cancelRuntimeUpload(2, 'upload-a')
  expect(upload.signal.aborted).toBe(false)

  cancelRuntimeUpload(1, 'upload-a')
  expect(upload.signal.aborted).toBe(true)
  upload.end()

  cancelRuntimeUpload(1, 'upload-b')
  const later = trackRuntimeUpload(sender(1), 'upload-b')
  expect(later.signal.aborted).toBe(false)
  later.end()
})

const answered = { ok: true, result: {} }
const diskFull = { ok: false, error: { code: 'ENOSPC', message: 'No space left on device' } }

it.each([
  ['withdraws a slice still queued here', false, answered, 'Upload canceled'],
  ['waits for a slice already sent', true, answered, 'Upload canceled'],
  ['keeps the failure of a slice already sent', true, diskFull, 'No space left on device']
])('on cancel, %s and sends no other', async (_, sent, reply, reason) => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-upload-cancel-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const sourceRootPath = join(dir, 'clip.bin')
  await writeFile(sourceRootPath, Buffer.alloc(RUNTIME_UPLOAD_SLICE_BYTES * 2))
  const stat = await lstat(sourceRootPath)

  const handlers = new Map<string, (event: unknown, args: unknown) => unknown>()
  registerFilesystemMutationHandlers(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the upload handlers never read the store.
    { getRepos: () => [], getSettings: () => ({ workspaceDir: dir }) } as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the upload handlers read only the sender's id and lifetime events.
    { handle: (channel, handler) => handlers.set(channel, handler as never) }
  )
  const event = { sender: Object.assign(new EventEmitter(), sender(1)) }
  // Like the transport: an abort ends the call at once, and a sent slice is answered after the cancel.
  const stoppedByCancel: boolean[] = []
  callRuntimeEnvironment.mockReset().mockImplementation((...call) => {
    const { signal, onDispatched }: { signal: AbortSignal; onDispatched: () => void } = call.at(-1)
    return new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason))
      if (sent) {
        onDispatched()
      }
      handlers.get('fs:cancelRuntimeUpload')!(event, { uploadId: 'upload-c' })
      stoppedByCancel.push(signal.aborted)
      resolve(reply)
    })
  })

  await expect(
    handlers.get('fs:uploadExternalFileToRuntime')!(event, {
      environmentId: 'env-1',
      sourceRootPath,
      entryRelativePath: '',
      expected: {
        byteLength: stat.size,
        inode: stat.ino,
        deviceId: stat.dev,
        modifiedAtMs: stat.mtimeMs
      },
      worktree: 'wt-1',
      relativePath: '.upload.tmp',
      uploadId: 'upload-c'
    })
  ).rejects.toThrow(reason)
  expect(stoppedByCancel).toEqual([!sent])
})
