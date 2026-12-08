import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it } from 'vitest'
import { resolveKnowledgeEvidence } from './knowledge-evidence'
import { readKnowledgeTextWindow } from './knowledge-files'
import { knowledgeQuerySchema } from '../../../shared/knowledge/knowledge-query'
import { knowledgeLifecycleFixture } from './knowledge-lifecycle.test-fixture.ts'

it('verifies immutable source identity inside the selected partition and rejects altered originals', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-knowledge-evidence-'))
  try {
    await mkdir(join(root, 'artifacts', 'sources'), { recursive: true })
    const text = 'The owner approved the garden plan.\n'
    const hash = createHash('sha256').update(text).digest('hex')
    await writeFile(join(root, 'artifacts', 'meeting.txt'), text)
    const descriptor = `{"attribution":"Planning meeting","format":"knowledge-source-v1","path":"artifacts/meeting.txt","sha256":"${hash}"}\n`
    const source = createHash('sha256').update(descriptor).digest('hex')
    await writeFile(join(root, 'artifacts', 'sources', `${source}.json`), descriptor)
    const result = await resolveKnowledgeEvidence(root, { source })
    expect(result.path).toBe('artifacts/meeting.txt')
    expect(result.attribution).toBe('Planning meeting')
    await writeFile(join(root, 'artifacts', 'meeting.txt'), 'An altered source')
    await expect(resolveKnowledgeEvidence(root, { source })).rejects.toThrow(
      'evidence hash mismatch'
    )
    await expect(
      resolveKnowledgeEvidence(root, { source, path: 'artifacts/another.txt', sha256: hash })
    ).rejects.toThrow('does not match its source descriptor')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('reads only evidence cited by an authorized current record and fences every continuation', async () => {
  const fixture = await knowledgeLifecycleFixture()
  try {
    const page = await fixture.page('Garden')
    const claim = await fixture.remember(page, 'Plant in spring.\nWater daily.')
    const query = knowledgeQuerySchema.parse({
      operation: 'evidence_read',
      id: claim.metadata.id,
      expectedHash: claim.hash,
      evidenceIndex: 0,
      maxChars: 16
    })
    if (query.operation !== 'evidence_read') {
      throw new Error('Expected an evidence read')
    }
    expect(await fixture.store.query(query, fixture.access)).toMatchObject({
      text: 'Plant in spring.',
      nextOffset: 16,
      verification: { hashMatches: true }
    })
    expect(await fixture.store.query({ ...query, offset: 16 }, fixture.access)).toMatchObject({
      text: '\nWater daily.',
      nextOffset: null,
      startLine: 1,
      endLine: 2
    })
    await expect(
      fixture.store.query(query, {
        ...fixture.access,
        scope: { visibility: 'conversation', sessionId: '123e4567-e89b-42d3-a456-426614174000' }
      })
    ).rejects.toThrow('unavailable or changed')
    const source = (await fixture.store.read(fixture.access)).evidence.get(claim.path)![0]!
    await writeFile(join(fixture.folder, 'private', source.path!), 'Changed source')
    await expect(fixture.store.query({ ...query, offset: 16 }, fixture.access)).rejects.toThrow(
      'unavailable or changed'
    )
  } finally {
    await fixture.close()
  }
})

it('streams and verifies the whole UTF-8 source while preserving split-byte and window Unicode boundaries', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-knowledge-text-'))
  try {
    const text = `${'x'.repeat(65535)}🌱\nok`
    const hash = createHash('sha256').update(text).digest('hex')
    await writeFile(join(root, 'source.txt'), text)
    expect(await readKnowledgeTextWindow(root, 'source.txt', hash, 65534, 2)).toMatchObject({
      text: 'x',
      nextOffset: 65535
    })
    expect(await readKnowledgeTextWindow(root, 'source.txt', hash, 65535, 2)).toMatchObject({
      text: '🌱',
      nextOffset: 65537
    })
    expect(await readKnowledgeTextWindow(root, 'source.txt', hash, 65537, 3)).toMatchObject({
      text: '\nok',
      nextOffset: null,
      startLine: 1,
      endLine: 2
    })
    await expect(readKnowledgeTextWindow(root, 'source.txt', hash, 65536, 2)).rejects.toThrow(
      'splits a Unicode character'
    )
    await writeFile(join(root, 'source.txt'), `${text.slice(0, -1)}!`)
    await expect(readKnowledgeTextWindow(root, 'source.txt', hash, 0, 2)).rejects.toThrow(
      'evidence hash mismatch'
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
