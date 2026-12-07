import { createHash } from 'node:crypto'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { installKnowledgeChange } from './knowledge-publication-files'

it('publishes exact binary snapshots idempotently and preserves an external edit on conflict', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-knowledge-publish-'))
  try {
    const proposed = Buffer.from([0, 1, 255, 42])
    const change = {
      path: 'private/artifacts/source.bin',
      beforeHash: null,
      beforeBytesBase64: null,
      bytesBase64: proposed.toString('base64')
    }
    await installKnowledgeChange(root, change)
    await installKnowledgeChange(root, change)
    expect(await readFile(join(root, change.path))).toEqual(Buffer.from([0, 1, 255, 42]))
    await writeFile(join(root, change.path), 'external edit')
    const replacement = {
      ...change,
      beforeHash: createHash('sha256').update(proposed).digest('hex'),
      beforeBytesBase64: proposed.toString('base64'),
      bytesBase64: Buffer.from('replacement').toString('base64')
    }
    await expect(installKnowledgeChange(root, replacement)).rejects.toThrow(
      'changed during publication'
    )
    expect(await readFile(join(root, change.path), 'utf8')).toBe('external edit')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
