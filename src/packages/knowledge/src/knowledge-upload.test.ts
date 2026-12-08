import { randomUUID } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { expect, it } from 'vitest'
import { z } from 'zod'
import { knowledgeQuerySchema } from '../../../shared/knowledge/knowledge-query'
import { knowledgeEvidenceSchema } from '../../../shared/knowledge/knowledge-record'
import { knowledgeLifecycleFixture } from './knowledge-lifecycle.test-fixture.ts'

const receiptSchema = z.object({
  requestId: z.uuid(),
  state: z.string(),
  nextOffset: z.number(),
  evidence: knowledgeEvidenceSchema.and(z.object({ path: z.string(), sha256: z.string() })),
  git: z.looseObject({ state: z.string() })
})

it('retains immutable chunk identities through restart and publishes one scoped binary source with exact Git bytes and fenced downloads', async () => {
  const fixture = await knowledgeLifecycleFixture()
  try {
    const bytes = Buffer.alloc(65553, 0xab)
    const input = {
      requestId: randomUUID(),
      expectedVaultId: fixture.fence().expectedVaultId,
      filename: 'fixture.dat',
      attribution: 'Seeded original',
      mediaType: 'application/octet-stream',
      offset: 0,
      bytesBase64: bytes.subarray(0, 49152).toString('base64'),
      final: false
    }
    await expect(
      fixture.store.attach(input, { ...fixture.access, writesEnabled: false })
    ).rejects.toThrow('writes are disabled')
    expect(() =>
      fixture.store.attach(input, {
        ...fixture.access,
        memoryFlush: { flushId: '123e4567-e89b-42d3-a456-426614174009' }
      })
    ).toThrow('only remember and save_page')
    const first = await fixture.store.attach(input, fixture.access)
    await expect(
      fixture.store.savePage(
        {
          ...fixture.fence(),
          requestId: input.requestId,
          title: 'Forbidden request reuse',
          type: 'project',
          body: 'Must not publish.'
        },
        fixture.access
      )
    ).rejects.toThrow('retained upload')
    expect(fixture.journal.mutation(input.requestId)).toBeNull()
    expect(first).toMatchObject({ state: 'uploading', nextOffset: 49152 })
    await fixture.reopen()
    expect(await fixture.store.attach(input, fixture.access)).toEqual(first)
    await expect(
      fixture.store.attach({ ...input, bytesBase64: 'YQ==' }, fixture.access)
    ).rejects.toThrow('replay differs')
    await expect(fixture.store.attach({ ...input, offset: 49153 }, fixture.access)).rejects.toThrow(
      'contiguous'
    )
    const conversation = {
      ...fixture.access,
      scope: {
        visibility: 'conversation' as const,
        sessionId: '123e4567-e89b-42d3-a456-426614174000'
      }
    }
    await expect(fixture.store.attach(input, conversation)).rejects.toThrow('authority')
    const final = {
      ...input,
      offset: 49152,
      bytesBase64: bytes.subarray(49152).toString('base64'),
      final: true
    }
    const receipt = receiptSchema.parse(await fixture.store.attach(final, fixture.access))
    expect(receipt).toMatchObject({
      state: 'published',
      nextOffset: 65553,
      git: { state: 'committed' },
      evidence: { size: 65553, filename: 'fixture.dat' }
    })
    expect(receipt.evidence.sha256).toBe(
      'd18a355de22c52a98ed69fa477356eaa64ab1fc05c97acc43a83d81ddf542ccd'
    )
    const path = join(fixture.folder, 'private', receipt.evidence.path)
    expect(await readFile(path)).toEqual(bytes)
    expect((await lstat(path)).nlink).toBe(1)
    const publication = fixture.journal.mutation(input.requestId)!
    expect(publication.plan.changes[0]).toMatchObject({
      bytesBase64: '',
      blob: {
        size: 65553,
        sha256: 'd18a355de22c52a98ed69fa477356eaa64ab1fc05c97acc43a83d81ddf542ccd'
      }
    })
    expect(JSON.stringify(publication.plan).length).toBeLessThan(4000)
    const git = await runProcess({
      program: 'git',
      args: ['rev-parse', `HEAD:private/${receipt.evidence.path}`],
      cwd: fixture.folder,
      timeoutMs: 10000
    })
    expect(git.code).toBe(0)
    expect(git.stdout.trim()).toBe('91ae843b45891b93dac12ca0a01f0333560edd48')
    await fixture.reopen()
    expect(await fixture.store.attach(final, fixture.access)).toEqual(receipt)
    await expect(
      fixture.store.attach({ ...final, offset: bytes.length, bytesBase64: '' }, fixture.access)
    ).rejects.toThrow('before finalization')
    const page = await fixture.store.savePage(
      {
        ...fixture.fence(),
        title: 'Source fixture',
        type: 'source',
        body: 'Retained binary.',
        evidence: [receipt.evidence]
      },
      fixture.access
    )
    const record = (await fixture.store.read(fixture.access)).current.find(
      (record) => record.metadata.id === page.items![0]!.id
    )!
    const query = knowledgeQuerySchema.parse({
      operation: 'attachment',
      id: record.metadata.id,
      expectedHash: record.hash,
      evidenceIndex: 0,
      offset: 32768,
      maxBytes: 32768
    })
    if (query.operation !== 'attachment') {
      throw new Error('Expected an attachment window')
    }
    expect(await fixture.store.query(query, fixture.access)).toMatchObject({
      size: 65553,
      offset: 32768,
      nextOffset: 65536,
      bytesBase64: bytes.subarray(32768, 65536).toString('base64')
    })
    await expect(fixture.store.query(query, conversation)).rejects.toThrow('unavailable')
    await expect(
      fixture.store.query({ ...query, expectedHash: '0'.repeat(64) }, fixture.access)
    ).rejects.toThrow('changed')
  } finally {
    await fixture.close()
  }
})

it('retains authored filenames while publishing long Unicode and reserved names as portable, bounded path components', async () => {
  const fixture = await knowledgeLifecycleFixture()
  try {
    for (const filename of [`${'花'.repeat(196)}.png`, `nul.${'x'.repeat(192)}.png`]) {
      const receipt = receiptSchema.parse(
        await fixture.store.attach(
          {
            requestId: randomUUID(),
            expectedVaultId: fixture.fence().expectedVaultId,
            filename,
            attribution: 'Seeded portable name',
            offset: 0,
            bytesBase64: '',
            final: true
          },
          fixture.access
        )
      )
      expect(receipt.state).toBe('published')
      expect(receipt.evidence.filename).toBe(filename)
      expect(receipt.evidence.path.endsWith('.png')).toBe(true)
      expect(Buffer.byteLength(receipt.evidence.path.split('/').at(-1)!)).toBeLessThan(150)
      expect((await lstat(join(fixture.folder, 'private', receipt.evidence.path))).size).toBe(0)
    }
  } finally {
    await fixture.close()
  }
})
