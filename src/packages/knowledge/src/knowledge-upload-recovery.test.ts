import { randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { link, lstat, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { knowledgeLifecycleFixture } from './knowledge-lifecycle.test-fixture.ts'

it('resumes incomplete upload installation and its own interrupted no-overwrite publication without exposing a partial catalog', async () => {
  const fixture = await knowledgeLifecycleFixture()
  try {
    const bytes = Buffer.alloc(65553, 0xab)
    for (const linked of [false, true]) {
      const input = {
        requestId: randomUUID(),
        expectedVaultId: fixture.fence().expectedVaultId,
        filename: 'original.md',
        attribution: 'Seeded upload crash boundary',
        offset: 0,
        bytesBase64: bytes.subarray(0, 49152).toString('base64'),
        final: false
      }
      await fixture.store.attach(input, fixture.access)
      const final = {
        ...input,
        offset: 49152,
        bytesBase64: bytes.subarray(49152).toString('base64'),
        final: true
      }
      await expect(
        fixture.store.attach(final, {
          ...fixture.access,
          assertCurrent: () => {
            const row = fixture.journal.uploads.row(input.requestId)
            const stage = row.stage && JSON.parse(row.stage)
            if (stage && statSync(join(fixture.folder, stage.path)).size > 0) {
              throw new Error('Fixture stop after durable staging began')
            }
          }
        })
      ).rejects.toThrow('durable staging began')
      expect(fixture.journal.mutation(input.requestId)!.receipt.state).toBe('pending')
      await expect(fixture.store.read(fixture.access)).rejects.toThrow('no partial catalog')
      const row = fixture.journal.uploads.row(input.requestId)
      const stage = JSON.parse(row.stage!)
      const stagedPath = join(fixture.folder, stage.path)
      if (linked) {
        await writeFile(stagedPath, bytes)
        await link(stagedPath, join(fixture.folder, row.path))
        expect((await lstat(stagedPath)).nlink).toBe(2)
      }
      await fixture.reopen()
      expect(await fixture.store.attach(final, fixture.access)).toMatchObject({
        state: 'published'
      })
      expect(await readFile(join(fixture.folder, row.path))).toEqual(bytes)
      expect((await lstat(join(fixture.folder, row.path))).nlink).toBe(1)
      expect((await fixture.store.read(fixture.access)).current).toEqual([])
    }
  } finally {
    await fixture.close()
  }
})
