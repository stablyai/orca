import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { AiVaultSession } from '../../../shared/ai-vault/contracts/ai-vault-types'
import type { SessionFileCandidate } from '../session-scanner-types'
import {
  enrichSessionFromSidecar,
  reuseUnchangedSidecarSession,
  sidecarAppliedByParser,
  sidecarEnrichesWithoutReparse
} from './session-scanner-sidecar-enrichment'
import { AI_VAULT_SCAN_CANCELLED_MESSAGE } from '../../../shared/ai-vault/contracts/ai-vault-types'

let dir = ''
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'vibe-enrich-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const candidate = (sessionDir: string): SessionFileCandidate => ({
  agent: 'mistral-vibe',
  file: {
    path: join(sessionDir, 'messages.jsonl'),
    mtimeMs: 1,
    modifiedAt: '2026-01-01T00:00:00.000Z'
  },
  codexHome: null
})

const fold = (overrides: Partial<AiVaultSession> = {}): AiVaultSession => ({
  id: 'local:mistral-vibe:full-1:messages.jsonl',
  executionHostId: 'local',
  agent: 'mistral-vibe',
  sessionId: 'full-1',
  title: 'First prompt',
  cwd: '/old',
  branch: null,
  model: null,
  filePath: join(dir, 'messages.jsonl'),
  codexHome: null,
  modifiedAt: '2026-01-01T00:00:00.000Z',
  messageCount: 0,
  previewMessages: [],
  createdAt: null,
  updatedAt: null,
  totalTokens: 0,
  queuedMessageCount: 0,
  subagentTranscriptCount: 0,
  resumeCommand: 'vibe --resume full-1',
  subagent: null,
  ...overrides
})

const writeMeta = async (sessionDir: string, meta: string) => {
  await mkdir(sessionDir, { recursive: true })
  await writeFile(join(sessionDir, 'messages.jsonl'), '')
  await writeFile(join(sessionDir, 'meta.json'), meta)
}

it('merges meta.json fields onto the cached fold without a reparse', async () => {
  const sessionDir = join(dir, 'session_20260101_120000_abcd1234')
  await writeMeta(
    sessionDir,
    JSON.stringify({
      session_id: 'full-1',
      title: 'Renamed session',
      environment: { working_directory: '/repo' },
      git_branch: 'main',
      config: { active_model: 'devstral' },
      stats: { session_total_llm_tokens: 99 },
      start_time: '2026-01-01T00:00:00.000Z',
      end_time: '2026-01-01T01:00:00.000Z'
    })
  )
  const result = await enrichSessionFromSidecar(candidate(sessionDir), fold(), 'linux')
  expect(result.refused).toBe(false)
  expect(result.session).toMatchObject({
    title: 'Renamed session',
    cwd: '/repo',
    branch: 'main',
    model: 'devstral',
    totalTokens: 99,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T01:00:00.000Z'
  })
  // cwd changed, so the resume command is rebuilt for the new folder.
  expect(result.session?.resumeCommand).toContain('/repo')
})

it('keeps the fold when meta.json is missing', async () => {
  const sessionDir = join(dir, 'session_20260101_120000_abcd1234')
  await mkdir(sessionDir, { recursive: true })
  await writeFile(join(sessionDir, 'messages.jsonl'), '')
  const before = fold()
  const result = await enrichSessionFromSidecar(candidate(sessionDir), before, 'linux')
  expect(result).toEqual({ session: before, refused: false })
})

it('refuses a corrupt meta.json so the next scan retries', async () => {
  const sessionDir = join(dir, 'session_20260101_120000_abcd1234')
  await writeMeta(sessionDir, '{not json')
  const before = fold()
  const result = await enrichSessionFromSidecar(candidate(sessionDir), before, 'linux')
  expect(result).toEqual({ session: before, refused: true })
})

it('vibe sidecar enriches without reparse, and its parser already applied it', () => {
  const c = candidate(join(dir, 'session_20260101_120000_abcd1234'))
  expect(sidecarEnrichesWithoutReparse(c)).toBe(true)
  expect(sidecarAppliedByParser(c)).toBe(true)
})

it('converges a short directory id to the full session id from meta.json, through the cache reuse path', async () => {
  const sessionDir = join(dir, 'session_20260101_120000_abcd1234')
  await writeMeta(sessionDir, JSON.stringify({ session_id: 'full-uuid-9' }))
  const before = fold({
    sessionId: 'abcd1234',
    id: 'local:mistral-vibe:abcd1234:messages.jsonl',
    resumeCommand: 'vibe --resume abcd1234'
  })
  const enriched = await enrichSessionFromSidecar(candidate(sessionDir), before, 'linux')
  // parseCachedInLane stores reuseUnchangedSidecarSession(entry.session, enriched.session).
  const stored = reuseUnchangedSidecarSession(before, enriched.session)
  expect(stored?.sessionId).toBe('full-uuid-9')
  // The id embeds the session id and the full transcript path, as the accumulator builds it.
  expect(stored?.id).toBe(`local:mistral-vibe:full-uuid-9:${before.filePath}`)
  expect(stored?.resumeCommand).toContain('full-uuid-9')
})

it('propagates scan cancellation instead of recording a refused sidecar', async () => {
  const sessionDir = join(dir, 'session_20260101_120000_abcd1234')
  await writeMeta(sessionDir, JSON.stringify({ session_id: 'full-1' }))
  const controller = new AbortController()
  controller.abort(new Error('scan stopped'))
  await expect(
    enrichSessionFromSidecar(candidate(sessionDir), fold(), 'linux', controller.signal)
  ).rejects.toThrow(AI_VAULT_SCAN_CANCELLED_MESSAGE)
})

it('reuseUnchangedSidecarSession keeps identity when only enriched fields match, merges otherwise', () => {
  const before = fold()
  const same = { ...fold() }
  expect(reuseUnchangedSidecarSession(before, same)).toBe(before)
  const renamed = fold({
    sessionId: 'full-2',
    id: 'local:mistral-vibe:full-2:messages.jsonl',
    title: 'Renamed',
    resumeCommand: 'vibe --resume full-2 --cwd /repo'
  })
  const merged = reuseUnchangedSidecarSession(before, renamed)
  expect(merged).not.toBe(before)
  expect(merged?.sessionId).toBe('full-2')
  expect(merged?.id).toBe('local:mistral-vibe:full-2:messages.jsonl')
  expect(merged?.title).toBe('Renamed')
  expect(merged?.resumeCommand).toBe('vibe --resume full-2 --cwd /repo')
  // Fields the sidecar does not carry stay from the previous fold.
  expect(merged?.messageCount).toBe(before.messageCount)
  expect(reuseUnchangedSidecarSession(before, null)).toBeNull()
})
