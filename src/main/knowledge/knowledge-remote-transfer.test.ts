import { expect, it } from 'vitest'
import { knowledgeRemoteChunkSchema } from '../../shared/knowledge/knowledge-remote-protocol'
import {
  RemoteKnowledgeTransfer,
  remoteKnowledgeBytes,
  remoteKnowledgeChunk
} from './knowledge-remote-transfer'

it('round-trips Unicode payloads above the relay frame limit and accepts only identical contiguous chunk replays', () => {
  const expected = { text: '𐐷 Knowledge evidence\n'.repeat(20000) }
  const bytes = remoteKnowledgeBytes(expected)
  const transfer = new RemoteKnowledgeTransfer()
  const first = remoteKnowledgeChunk(bytes, 0)
  expect(transfer.accept(first)).toBeNull()
  expect(transfer.accept(first)).toBeNull()
  expect(() =>
    transfer.accept({ ...first, data: Buffer.from('changed').toString('base64') })
  ).toThrow('replay changed')
  expect(() => transfer.accept(remoteKnowledgeChunk(bytes, transfer.offset + 1))).toThrow(
    'contiguous'
  )
  let result: Buffer | null = null
  while (!result) {
    result = transfer.accept(remoteKnowledgeChunk(bytes, transfer.offset))
  }
  expect(JSON.parse(result.toString('utf8'))).toEqual(expected)
  expect(result.equals(bytes)).toBe(true)
})

it('rejects invalid encodings, transfer identity changes, oversized allocations and corrupt completed bytes', () => {
  const bytes = remoteKnowledgeBytes({ text: 'seeded evidence' })
  const chunk = remoteKnowledgeChunk(bytes, 0)
  expect(() =>
    new RemoteKnowledgeTransfer().accept({ ...chunk, offset: 1, total: chunk.total + 1 })
  ).toThrow('start at zero')
  expect(() => new RemoteKnowledgeTransfer().accept({ ...chunk, data: `${chunk.data}\n` })).toThrow(
    'bytes are invalid'
  )
  expect(() => new RemoteKnowledgeTransfer().accept({ ...chunk, sha256: '0'.repeat(64) })).toThrow(
    'digest does not match'
  )
  expect(
    knowledgeRemoteChunkSchema.safeParse({ ...chunk, total: 16 * 1024 * 1024 + 1 }).success
  ).toBe(false)
  const transfer = new RemoteKnowledgeTransfer()
  const larger = remoteKnowledgeChunk(remoteKnowledgeBytes({ text: 'x'.repeat(300000) }), 0)
  expect(transfer.accept(larger)).toBeNull()
  expect(() => transfer.accept({ ...larger, total: larger.total + 1 })).toThrow('identity changed')
})
