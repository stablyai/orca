import { expect, it } from 'vitest'
import { rankSessionHits, type SessionRow } from './session-search-hit-ranking'

function session(id: number, messageCount: number, hash: string, hashCount: number): SessionRow {
  return {
    id,
    agent: 'claude',
    session_id: String(id),
    file_path: `/sessions/${id}.jsonl`,
    codex_home: null,
    title: 'fork',
    cwd: '/repo',
    branch: null,
    updated_at: `2026-12-0${id}T00:00:00Z`,
    message_count: messageCount,
    resume_command: 'resume',
    content_hash: hash,
    content_hash_count: hashCount
  }
}

it('keeps forks that share only a capped prefix but folds complete duplicates', () => {
  const hits = rankSessionHits(
    [
      session(1, 34000, 'opening-prefix', 8),
      session(2, 62000, 'opening-prefix', 8),
      // Tool-only records count as messages without adding hashed text.
      session(3, 5, 'whole-transcript', 4),
      session(4, 5, 'whole-transcript', 4)
    ],
    new Map(),
    'newest'
  )
  expect(hits.map((hit) => [hit.session.id, hit.duplicateCount])).toEqual([
    [4, 2],
    [2, 1],
    [1, 1]
  ])
})

it('folds just below the hash cap and keeps capped copies apart even when counts match', () => {
  const hits = rankSessionHits(
    [
      session(1, 7, 'seven', 7),
      session(2, 7, 'seven', 7),
      // A capped hash cannot prove the tails match, so untouched copies stay visible.
      session(3, 8, 'eight', 8),
      session(4, 8, 'eight', 8)
    ],
    new Map(),
    'newest'
  )
  expect(hits.map((hit) => [hit.session.id, hit.duplicateCount])).toEqual([
    [4, 1],
    [3, 1],
    [2, 2]
  ])
})
