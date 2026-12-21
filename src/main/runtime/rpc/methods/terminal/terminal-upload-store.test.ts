import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it } from 'vitest'
import { TerminalUploadStore } from './terminal-upload-store'

it('keeps temporary uploads separate and restricts deletion to the paired uploader until expiry', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-test-upload-'))
  try {
    const store = new TerminalUploadStore(root)
    async function save(text: string) {
      const start = await store.handle('first', {
        action: 'start',
        name: 'same name.txt',
        byteLength: text.length
      })
      if (!('uploadId' in start)) {
        throw new Error('Expected upload ID')
      }
      const { uploadId } = start
      await store.handle('first', {
        action: 'append',
        uploadId,
        offset: 0,
        contentBase64: Buffer.from(text).toString('base64')
      })
      const file = await store.handle('first', { action: 'commit', uploadId })
      if (!('path' in file)) {
        throw new Error('Expected a path')
      }
      return { path: file.path, uploadId }
    }
    const one = await save('one')
    const two = await save('two')
    const deletion = { action: 'delete', uploadId: one.uploadId } as const
    await expect(store.handle('second', deletion)).rejects.toThrow('Upload not found')
    expect(await readFile(one.path, 'utf8')).toBe('one')
    await store.handle('first', deletion)
    await expect(readFile(one.path)).rejects.toMatchObject({ code: 'ENOENT' })
    const created = (await stat(dirname(two.path))).mtimeMs
    await store.sweep(created + 23 * 60 * 60 * 1000)
    expect(await readFile(two.path, 'utf8')).toBe('two')
    await store.sweep(created + 25 * 60 * 60 * 1000)
    await expect(readFile(two.path)).rejects.toMatchObject({ code: 'ENOENT' })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
