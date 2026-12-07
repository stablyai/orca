import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it } from 'vitest'
import { scanKnowledgePartition } from './knowledge-scan'

const page = `---
format: knowledge-record-v1
id: project-garden
revision: 1
kind: page
title: Garden
recorded_at: 2026-12-06T12:00:00Z
updated_at: 2026-12-06T12:00:00Z
scope:
  visibility: private
lifecycle: active
---
Current garden plan.
`

it('withholds mismatched scopes and marks duplicate identities without traversing other partitions', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-knowledge-scan-'))
  try {
    await mkdir(join(root, 'private'))
    await mkdir(join(root, 'conversations'))
    await writeFile(join(root, 'private', 'garden.md'), page)
    await writeFile(join(root, 'private', 'duplicate.md'), page)
    await writeFile(
      join(root, 'private', 'foreign.md'),
      page.replace(
        'visibility: private',
        'visibility: conversation\n  sessionId: 123e4567-e89b-42d3-a456-426614174000'
      )
    )
    await writeFile(
      join(root, 'conversations', 'unread.md'),
      'This is not part of the authorized scan'
    )
    const catalog = await scanKnowledgePartition(root, { visibility: 'private' })
    expect(catalog.records.map((record) => record.path)).toEqual(['duplicate.md', 'garden.md'])
    expect([...catalog.duplicateIds]).toEqual(['project-garden'])
    expect(catalog.diagnostics.map((issue) => [issue.path, issue.code])).toEqual([
      ['foreign.md', 'scope-mismatch'],
      ['duplicate.md', 'duplicate-id'],
      ['garden.md', 'duplicate-id']
    ])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
