import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it } from 'vitest'
import { readKnowledgeCatalog } from './knowledge-catalog'

const header = `format: knowledge-record-v1
revision: 1
recorded_at: 2026-12-06T12:00:00Z
updated_at: 2026-12-06T12:00:00Z
scope: {visibility: private}
lifecycle: active`

it('honors durable withdrawal guards and excludes transitive dependents after external restoration', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-knowledge-current-'))
  try {
    const partition = join(root, 'private')
    await mkdir(join(partition, 'projects'), { recursive: true })
    await mkdir(join(partition, 'claims'))
    await mkdir(join(partition, 'artifacts'))
    const source = 'The garden work is approved.\n'
    const hash = createHash('sha256').update(source).digest('hex')
    await writeFile(join(partition, 'artifacts', 'source.txt'), source)
    await writeFile(
      join(partition, 'projects', 'garden.md'),
      `---\n${header}\nid: garden\nkind: page\ntitle: Garden\n---\nThe current project.\n`
    )
    await writeFile(
      join(partition, 'claims', 'approval.md'),
      `---\n${header}\nid: approval\nkind: claim\ntitle: Approved\nclaim_kind: decision\nassertion_origin: source\nentities: [garden]\nevidence: [{path: artifacts/source.txt, sha256: ${hash}}]\n---\nApproved.\n`
    )
    await writeFile(
      join(partition, 'claims', 'follow-up.md'),
      `---\n${header}\nid: follow-up\nkind: claim\ntitle: Follow up\nclaim_kind: commitment\nassertion_origin: user_belief\ndependencies: [approval]\nevidence: [{path: artifacts/source.txt, sha256: ${hash}}]\n---\nProceed.\n`
    )
    const current = await readKnowledgeCatalog(
      root,
      { visibility: 'private' },
      Date.parse('2026-12-06T13:00:00Z'),
      new Map()
    )
    expect(current.current.map((record) => record.metadata.id).sort()).toEqual([
      'approval',
      'follow-up',
      'garden'
    ])
    const restored = await readKnowledgeCatalog(
      root,
      { visibility: 'private' },
      Date.parse('2026-12-06T13:00:00Z'),
      new Map([['garden', 'withdrawn']])
    )
    expect(restored.current).toEqual([])
    expect(
      restored.diagnostics
        .filter((issue) => issue.code === 'unavailable-reference')
        .map((issue) => issue.path)
        .sort()
    ).toEqual(['claims/approval.md', 'claims/follow-up.md'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('does not silently activate the default ontology when the private extension is malformed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-knowledge-ontology-fail-'))
  try {
    await mkdir(join(root, 'private', 'projects'), { recursive: true })
    await writeFile(
      join(root, 'private', 'projects', 'garden.md'),
      `---\n${header}\nid: garden\nkind: page\ntitle: Garden\n---\nThe current project.\n`
    )
    await writeFile(join(root, 'private', 'ontology.yaml'), 'format: wrong\nname: broken\n')
    const catalog = await readKnowledgeCatalog(
      root,
      { visibility: 'private' },
      Date.parse('2026-12-06T13:00:00Z'),
      new Map()
    )
    expect(catalog.ontology).toBeNull()
    expect(catalog.current).toEqual([])
    expect(
      catalog.diagnostics
        .filter((issue) => issue.code === 'ontology-unavailable')
        .map((issue) => issue.path)
    ).toEqual(['ontology.yaml'])
    const conversationId = '123e4567-e89b-42d3-a456-426614174000'
    const conversationRoot = join(root, 'conversations', conversationId)
    await mkdir(join(conversationRoot, 'projects'), { recursive: true })
    await writeFile(
      join(conversationRoot, 'projects', 'private-plan.md'),
      `---\n${header.replace('scope: {visibility: private}', `scope: {visibility: conversation, sessionId: ${conversationId}}`)}\nid: conversation-plan\nkind: page\ntitle: Conversation plan\n---\nThe scoped plan.\n`
    )
    const conversation = await readKnowledgeCatalog(
      root,
      { visibility: 'conversation', sessionId: conversationId },
      Date.parse('2026-12-06T13:00:00Z'),
      new Map()
    )
    expect(conversation.current.map((record) => record.metadata.id)).toEqual(['conversation-plan'])
    expect(conversation.diagnostics).toEqual([])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
