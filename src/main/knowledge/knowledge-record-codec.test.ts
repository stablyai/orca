import { describe, expect, it } from 'vitest'
import { decodeKnowledgeRecord, encodeKnowledgeRecord } from './knowledge-record-codec'

const page = `---
format: knowledge-record-v1
id: project-garden
revision: 1
kind: page
title: Community garden
recorded_at: 2026-12-06T12:00:00Z
updated_at: 2026-12-06T12:00:00Z
scope:
  visibility: private
lifecycle: active
custom:
  decision: Keep the original attribution
---
## State
Planting starts in spring. 🌱
`

describe('Knowledge record codec', () => {
  it('preserves unknown metadata and exact body across a save', () => {
    const record = decodeKnowledgeRecord('projects/garden.md', Buffer.from(page))
    const saved = encodeKnowledgeRecord({ ...record.metadata, revision: 2 }, record.body)
    const restored = decodeKnowledgeRecord('projects/renamed.md', Buffer.from(saved))
    expect(restored.metadata.id).toBe('project-garden')
    expect(restored.metadata.revision).toBe(2)
    expect(restored.metadata.custom).toEqual({ decision: 'Keep the original attribution' })
    expect(restored.body).toBe('## State\nPlanting starts in spring. 🌱\n')
  })

  it('rejects ambiguous YAML and non-UTF-8 bytes before returning a record', () => {
    expect(() =>
      decodeKnowledgeRecord(
        'page.md',
        Buffer.from(page.replace('revision: 1', 'revision: 1\nrevision: 2'))
      )
    ).toThrow('Invalid YAML')
    expect(() =>
      decodeKnowledgeRecord('page.md', Buffer.concat([Buffer.from(page), Buffer.from([0xff])]))
    ).toThrow(TypeError)
    expect(() =>
      decodeKnowledgeRecord(
        'page.md',
        Buffer.from(page.replace('visibility: private', 'visibility: private\n  sessionId: forged'))
      )
    ).toThrow('Unrecognized key')
  })
})
