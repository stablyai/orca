import type { KnowledgeSourceFrame } from '../../../shared/knowledge/knowledge-source-file'
import { mkdir, writeFile, link, symlink, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { streamKnowledgeWorkspaceSource } from './knowledge-source-file-stream'
import { knowledgeLifecycleFixture } from './knowledge-lifecycle.test-fixture.ts'

const sha256 = 'd18a355de22c52a98ed69fa477356eaa64ab1fc05c97acc43a83d81ddf542ccd'

it('bounds host-file reads to the trusted workspace, verifies the observed source and rejects linked files before yielding bytes', async () => {
  const fixture = await knowledgeLifecycleFixture()
  try {
    const root = join(dirname(fixture.folder), 'workspace')
    const base = join(root, 'sub')
    await mkdir(base, { recursive: true })
    const bytes = Buffer.alloc(65553, 0xab)
    await writeFile(join(root, 'source.dat'), bytes)
    await writeFile(join(dirname(root), 'outside.dat'), bytes)
    const source = { root, base, path: '../source.dat', sha256 }
    const consume = async (path: string, hash = sha256) => {
      const output: KnowledgeSourceFrame[] = []
      for await (const frame of streamKnowledgeWorkspaceSource(
        { ...source, path, sha256: hash },
        () => {}
      )) {
        output.push(frame)
      }
      return output
    }
    await expect(consume('../../outside.dat')).rejects.toThrow('Unsafe knowledge path')
    await expect(consume('../source.dat', '0'.repeat(64))).rejects.toThrow('observed SHA-256')
    if (process.platform !== 'win32') {
      await symlink(join(root, 'source.dat'), join(root, 'linked.dat'))
      await expect(consume('../linked.dat')).rejects.toThrow('regular files')
    }
    await link(join(root, 'source.dat'), join(root, 'hard.dat'))
    await expect(consume('../source.dat')).rejects.toThrow('hard links')
    await unlink(join(root, 'hard.dat'))
    const frames = await consume('../source.dat')
    expect(frames).toMatchObject([
      { type: 'ready', size: 65553, filename: 'source.dat' },
      { type: 'chunk', offset: 0 },
      { type: 'chunk', offset: 49152 }
    ])
    expect(
      frames
        .filter((frame) => frame.type === 'chunk')
        .map((frame) => Buffer.from(frame.bytesBase64, 'base64').length)
    ).toEqual([49152, 16401])
  } finally {
    await fixture.close()
  }
})

it('never finalizes an upload when the host source changes mid-stream, and permits an exact explicit retry of retained chunks', async () => {
  const fixture = await knowledgeLifecycleFixture()
  try {
    const root = join(dirname(fixture.folder), 'workspace')
    await mkdir(root)
    const bytes = Buffer.alloc(65553, 0xab)
    const path = join(root, 'source.dat')
    await writeFile(path, bytes)
    const source = { root, base: root, path: 'source.dat', sha256 }
    const input = {
      requestId: randomUUID(),
      expectedVaultId: fixture.fence().expectedVaultId,
      filename: 'source.dat',
      attribution: 'Seeded host file',
      expectedSha256: sha256,
      sourceIdentity: 'a'.repeat(64)
    }
    const stream = streamKnowledgeWorkspaceSource(source, () => {})
    expect((await stream.next()).value).toMatchObject({ type: 'ready' })
    const first = (await stream.next()).value
    if (!first || first.type !== 'chunk') {
      throw new Error('Expected first source chunk')
    }
    await fixture.store.attach(
      { ...input, offset: first.offset, bytesBase64: first.bytesBase64, final: false },
      fixture.access
    )
    await writeFile(path, 'Source changed after its first chunk.')
    await expect(async () => {
      for await (const _frame of stream) {
        /* drain validates the original handle */
      }
    }).rejects.toThrow('changed')
    expect(fixture.journal.mutation(input.requestId)).toBeNull()
    expect((await fixture.store.read(fixture.access)).current).toEqual([])
    await fixture.reopen()
    await writeFile(path, bytes)
    let offset = 0
    for await (const frame of streamKnowledgeWorkspaceSource(source, () => {})) {
      if (frame.type === 'chunk') {
        await fixture.store.attach(
          { ...input, offset: frame.offset, bytesBase64: frame.bytesBase64, final: false },
          fixture.access
        )
        offset = frame.offset + Buffer.byteLength(frame.bytesBase64, 'base64')
      }
    }
    expect(
      await fixture.store.attach({ ...input, offset, bytesBase64: '', final: true }, fixture.access)
    ).toMatchObject({ state: 'published', evidence: { sha256 } })
  } finally {
    await fixture.close()
  }
})
