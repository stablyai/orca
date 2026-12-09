import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { replaceLocalFileBytesIfUnchanged } from './local-disk-bytes-replace'

it('saves binary files with long valid names without lengthening the destination basename', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-binary-name-'))
  const names = [`${'a'.repeat(230)}.bin`, `${'雪'.repeat(76)}.bin`]
  const original = Buffer.from([0, 1, 2])
  const edited = Buffer.from([0, 3, 4])
  const expectedSha256 = createHash('sha256').update(original).digest('hex')
  try {
    await Promise.all(names.map((name) => writeFile(join(dir, name), original)))
    const saved = await Promise.allSettled(
      names.map((name) =>
        replaceLocalFileBytesIfUnchanged(
          join(dir, name),
          (temporary) => writeFile(temporary, edited),
          { expectedSha256 }
        )
      )
    )
    expect(saved).toEqual([
      { status: 'fulfilled', value: { ok: true } },
      { status: 'fulfilled', value: { ok: true } }
    ])
    for (const name of names) {
      expect(await readFile(join(dir, name))).toEqual(edited)
    }
    expect((await readdir(dir)).sort()).toEqual(names.sort())
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
