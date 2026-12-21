import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AgentSessionProviderHandleLink } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { provePiDialogueSource, readPiDialogueSourceProof } from './rpc-dialogue-source-proof'

const boundary = { epoch: 'fixture-epoch', sequence: 42 }
const first = {
  id: 'message-first',
  parentId: null,
  type: 'message',
  message: { role: 'user', content: '첫 질문' }
}
const compact = {
  id: 'compact-entry',
  parentId: first.id,
  type: 'compaction',
  firstKeptEntryId: first.id,
  summary: 'unexported fixture summary'
}
const last = {
  id: 'message-last',
  parentId: compact.id,
  type: 'message',
  message: {
    role: 'assistant',
    content: [
      { type: 'text', text: '긴 응답' },
      { type: 'thinking', thinking: 'unexported' }
    ]
  }
}

function tree(...entries: unknown[]): string {
  return `${[{ type: 'session', version: 3, id: 'native-fixture' }, ...entries].map((entry) => JSON.stringify(entry)).join('\n')}\n`
}

describe('Pi native dialogue proof', () => {
  it('requires the whole linear tree across compaction and rejects forks, missing ancestors and partial tails', () => {
    const source = tree(first, compact, last)
    const proof = provePiDialogueSource(source, last.id, 'sample-chat', boundary)
    expect(proof.native_entry_count).toBe(3)
    expect(proof.visible).toHaveLength(2)
    expect(proof.native_excluded_blocks).toEqual({ image: 0, thinking: 1, toolCall: 0 })
    for (const incomplete of [
      tree(compact, last),
      tree(first, { ...compact, firstKeptEntryId: 'missing' }, last),
      tree(first, compact, { ...last, parentId: first.id }),
      tree(first, first, compact, last),
      source.trimEnd()
    ]) {
      expect(() => provePiDialogueSource(incomplete, last.id, 'sample-chat', boundary)).toThrow(
        'Complete Pi source proof unavailable'
      )
    }
  })

  it('counts supported exclusions and refuses unknown selected message blocks', () => {
    const internal = {
      ...last,
      message: {
        role: 'assistant',
        content: [...last.message.content, { type: 'toolCall', id: 'fixture-call' }]
      }
    }
    const image = {
      ...first,
      message: {
        role: 'user',
        content: [{ type: 'text', text: first.message.content }, { type: 'image' }]
      }
    }
    expect(
      provePiDialogueSource(tree(image, compact, internal), last.id, 'sample-chat', boundary)
        .native_excluded_blocks
    ).toEqual({ image: 1, thinking: 1, toolCall: 1 })
    const unknown = {
      ...last,
      message: {
        role: 'assistant',
        content: [...last.message.content, { type: 'future-protocol-block' }]
      }
    }
    expect(() =>
      provePiDialogueSource(tree(first, compact, unknown), last.id, 'sample-chat', boundary)
    ).toThrow('Complete Pi source proof unavailable')
  })

  it('rejects provider-lineage changes and stale epoch/cursor/leaf claims without exposing local paths', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'orca-dialogue-fixture-'))
    const path = join(directory, 'native-fixture.jsonl')
    try {
      await writeFile(path, tree(first, compact, last))
      const original = {
        linkId: 'fixture-link',
        origin: 'created',
        mintedAtFence: 1,
        observedAt: 0,
        handle: {
          transport: 'jsonl-rpc',
          agent: 'pi',
          nativeId: path,
          resumeCursor: JSON.stringify({ entry: last.id, ...boundary })
        }
      } satisfies AgentSessionProviderHandleLink
      const result = await readPiDialogueSourceProof([original], 'sample-chat', boundary)
      expect(result.provider_binding_sha256).toMatch(/^[a-f0-9]{64}$/)
      expect(JSON.stringify(result)).not.toContain(path)
      expect(JSON.stringify(result)).not.toContain('native-fixture')
      await expect(
        readPiDialogueSourceProof(
          [original, { ...original, origin: 'forked' }],
          'sample-chat',
          boundary
        )
      ).rejects.toThrow('Complete Pi source proof unavailable')
      for (const mismatch of [
        { ...boundary, epoch: 'reset-fixture' },
        { ...boundary, sequence: 43 }
      ]) {
        await expect(
          readPiDialogueSourceProof([original], 'sample-chat', mismatch)
        ).rejects.toThrow('Complete Pi source proof unavailable')
      }
      await writeFile(
        path,
        tree(first, compact, last, { id: 'later-entry', parentId: last.id, type: 'session_info' })
      )
      await expect(readPiDialogueSourceProof([original], 'sample-chat', boundary)).rejects.toThrow(
        'Complete Pi source proof unavailable'
      )
    } finally {
      await rm(directory, { recursive: true })
    }
  })
})
