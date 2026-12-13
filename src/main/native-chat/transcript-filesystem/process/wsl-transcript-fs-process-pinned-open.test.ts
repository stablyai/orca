import { link, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { NOT_PINNED_REGULAR_FILE } from './pinned-regular-file'
import { WslTranscriptFsProcessOperations } from './wsl-transcript-fs-process-operations'

it('opens only a singly linked regular file when the helper is asked for one', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-wsl-helper-pinned-open-'))
  const operations = new WslTranscriptFsProcessOperations()
  let id = 0
  const open = (name: string, regularFile?: boolean) =>
    operations.execute({ id: ++id, operation: 'open', path: join(root, name), regularFile })
  const read = async (handleId: unknown) => {
    expect.assert(typeof handleId === 'number')
    const bytes = await operations.execute({
      id: ++id,
      operation: 'read',
      handleId,
      position: 0,
      length: 64
    })
    await operations.execute({ id: ++id, operation: 'close', handleId })
    expect.assert(Buffer.isBuffer(bytes))
    return bytes.toString('utf8')
  }
  try {
    await writeFile(join(root, 'log.jsonl'), 'own log')
    await writeFile(join(root, 'outside.jsonl'), 'outside')
    await link(join(root, 'outside.jsonl'), join(root, 'hard.jsonl'))

    expect(await read(await open('log.jsonl', true))).toBe('own log')
    await expect(open('hard.jsonl', true)).rejects.toMatchObject({
      code: NOT_PINNED_REGULAR_FILE,
      path: join(root, 'hard.jsonl')
    })
    await expect(open('.', true)).rejects.toMatchObject({ code: NOT_PINNED_REGULAR_FILE })
    // Other callers keep the plain open.
    expect(await read(await open('hard.jsonl'))).toBe('outside')
    if (process.platform !== 'win32') {
      await symlink(join(root, 'outside.jsonl'), join(root, 'soft.jsonl'))
      await expect(open('soft.jsonl', true)).rejects.toMatchObject({
        code: NOT_PINNED_REGULAR_FILE
      })
      expect(await read(await open('soft.jsonl'))).toBe('outside')
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
