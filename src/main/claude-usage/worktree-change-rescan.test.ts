import { mkdtemp, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { scanClaudeUsageFiles } from './scanner'
import { resolveAutomationRunUsage } from './claude-usage-automation-attribution'
import {
  botRunClaudeUsageState,
  claudeUsageStateAccess
} from './claude-usage-automation-attribution.test-fixture'
import { parseClaudeUsageReport, serializeClaudeUsageReport } from './persisted-usage-report'
import { normalizeClaudeUsageSourceFiles } from './persisted-projection-validation'
import { readClaudeUsageSourceCache, writeClaudeUsageSourceCache } from './persisted-source-cache'
import { listClaudeTranscriptFiles } from './transcript-file-discovery'
import { getUsageWorktreeFingerprint } from '../usage/worktree-attribution/usage-worktree-refs'

vi.mock('./transcript-file-discovery', () => ({ listClaudeTranscriptFiles: vi.fn() }))

let directory: string
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'orca-claude-worktree-change-'))
})
afterEach(async () => {
  vi.restoreAllMocks()
  await rm(directory, { recursive: true, force: true })
})

const turn = (sessionId: string, id: number, inputTokens: number, outputTokens = 0) =>
  `${JSON.stringify({
    type: 'assistant',
    sessionId,
    timestamp: '2026-10-09T12:00:00.000Z',
    cwd: join(directory, 'wt'),
    requestId: `request-${id}`,
    message: {
      id: `message-${id}`,
      model: 'claude-sonnet-4-6',
      usage: { input_tokens: inputTokens, output_tokens: outputTokens }
    }
  })}\n`

it('retains the latest session model and separate subagent prices in the saved report', async () => {
  const main = join(directory, 'session.jsonl')
  const child = join(directory, 'subagent.jsonl')
  const start = Date.parse('2026-10-09T12:00:00Z')
  const row = (id: number, model: string, input: number) =>
    `${JSON.stringify({
      type: 'assistant',
      sessionId: 'session',
      timestamp: new Date(start + id * 1000).toISOString(),
      requestId: `request-${id}`,
      message: { id: `message-${id}`, model, usage: { input_tokens: input } }
    })}\n`
  await writeFile(main, row(2, 'claude-opus-4-6', 2000))
  await writeFile(child, row(1, 'claude-haiku-4-5', 14000))
  vi.mocked(listClaudeTranscriptFiles).mockResolvedValue([main, child])

  const scan = await scanClaudeUsageFiles([])
  const saved = serializeClaudeUsageReport({ ...botRunClaudeUsageState(), ...scan })
  const restored = await parseClaudeUsageReport(saved)
  const usage = await resolveAutomationRunUsage(
    {
      worktreeId: null,
      terminalSessionId: null,
      providerSessionId: 'session',
      startedAt: start,
      completedAt: start + 3000
    },
    claudeUsageStateAccess(restored)
  )

  expect(usage.model).toBe('claude-opus-4-6')
  expect(usage.estimatedCostUsd).toBeCloseTo(0.024, 8)
})

it('keeps promoted token counts when a mixed-model cache outlives its duplicate', async () => {
  const owner = join(directory, 'a-owner.jsonl')
  const duplicate = join(directory, 'b-fork.jsonl')
  const opus = turn('lead', 2, 25).replace('claude-sonnet-4-6', 'claude-opus-4-6')
  await writeFile(owner, turn('lead', 1, 2, 10) + opus)
  await writeFile(duplicate, turn('fork', 1, 2, 3080))
  vi.mocked(listClaudeTranscriptFiles).mockResolvedValue([owner, duplicate])
  const { processedFiles } = await scanClaudeUsageFiles([])

  // Earlier v3 caches retained duplicate maxima without per-model session totals.
  const cached = processedFiles[0]
  cached.projectionVersion = 3
  delete cached.modelBreakdownFor
  delete cached.sessions[0].locationModelBreakdown
  await unlink(duplicate)
  vi.mocked(listClaudeTranscriptFiles).mockResolvedValue([owner])

  const { sessions } = await scanClaudeUsageFiles([], processedFiles)
  expect(sessions[0].totalOutputTokens).toBe(3080)
  expect(sessions[0].locationModelBreakdown).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ model: 'claude-sonnet-4-6', outputTokens: 3080 })
    ])
  )
})

class WorkerStopped extends Error {}

// Fork `b` copies owner `a`'s turn; `a` owns it and `b` defers it until `a` disappears.
async function forkedHistory() {
  const owner = join(directory, 'a-owner.jsonl')
  const other = join(directory, 'c-other.jsonl')
  await writeFile(owner, turn('original', 1, 100))
  await writeFile(join(directory, 'b-fork.jsonl'), turn('fork', 1, 100))
  await writeFile(other, turn('other', 2, 50))
  const files = [owner, join(directory, 'b-fork.jsonl'), other]
  vi.mocked(listClaudeTranscriptFiles).mockImplementation(async () => [...files])
  const worktree = { worktreeId: 'repo::wt', path: join(directory, 'wt'), displayName: 'wt' }
  const scan = async (displayName: string, stopAtCheckpoint = false) => {
    const rows = [{ ...worktree, displayName }]
    const ref = {
      path: join(directory, 'sources.json'),
      schemaVersion: 7,
      worktreeFingerprint: getUsageWorktreeFingerprint(new Map([['repo', rows]]))
    }
    const previous = await readClaudeUsageSourceCache(ref)
    try {
      const result = await scanClaudeUsageFiles(
        rows.map((row) => ({ repoId: 'repo', ...row })),
        previous.sources,
        undefined,
        [],
        previous.verifiedSources,
        async (checkpoint) => {
          await writeClaudeUsageSourceCache(ref, checkpoint)
          if (stopAtCheckpoint) {
            throw new WorkerStopped()
          }
        }
      )
      await writeClaudeUsageSourceCache(ref, result.processedFiles)
      return result.dailyAggregates.map((day) => [day.projectLabel, day.inputTokens])
    } catch (error) {
      if (error instanceof WorkerStopped) {
        return null
      }
      throw error
    }
  }
  const deleteOwner = async () => {
    await unlink(owner)
    files.splice(0, 1)
  }
  return { scan, deleteOwner, other }
}

it('reclaims a fork copy when its owner is deleted while the worktree is renamed', async () => {
  const history = await forkedHistory()
  expect(await history.scan('wt')).toEqual([['wt', 150]])
  await history.deleteOwner()
  expect(await history.scan('renamed')).toEqual([['renamed', 150]])
})

it('never checkpoints away a pending reclaim, so a quit mid-scan loses no usage', async () => {
  const history = await forkedHistory()
  expect(await history.scan('wt')).toEqual([['wt', 150]])
  let now = Date.now()
  vi.spyOn(Date, 'now').mockImplementation(() => (now += 60_000))
  await history.deleteOwner()
  await writeFile(history.other, turn('other', 2, 50) + turn('other', 3, 25))
  await history.scan('wt', true)
  expect(await history.scan('wt')).toEqual([['wt', 175]])
})

it('propagates higher output tokens from a deferred duplicate copy to the owning file without double-counting', async () => {
  const owner = join(directory, 'a-owner.jsonl')
  const duplicate = join(directory, 'b-subagent.jsonl')
  await writeFile(owner, turn('lead', 1, 2, 10))
  await writeFile(duplicate, turn('sub', 1, 2, 3080))
  vi.mocked(listClaudeTranscriptFiles).mockResolvedValue([owner, duplicate])
  const rows = [{ worktreeId: 'repo::wt', path: join(directory, 'wt'), displayName: 'wt' }]
  const ref = {
    path: join(directory, 'sources.json'),
    schemaVersion: 7,
    worktreeFingerprint: getUsageWorktreeFingerprint(new Map([['repo', rows]]))
  }

  const first = await scanClaudeUsageFiles(
    rows.map((row) => ({ repoId: 'repo', ...row })),
    [],
    undefined,
    []
  )
  expect(first.sessions).toHaveLength(1)
  expect(first.sessions[0].turnCount).toBe(1)
  expect(first.sessions[0].totalOutputTokens).toBe(3080)
  expect(first.dailyAggregates[0].outputTokens).toBe(3080)

  // Persisted owner projection must pass integrity verification and retain the promoted count on reuse.
  await writeClaudeUsageSourceCache(ref, first.processedFiles)
  const cached = await readClaudeUsageSourceCache(ref)
  expect(cached.sources).toHaveLength(2)
  const second = await scanClaudeUsageFiles(
    rows.map((row) => ({ repoId: 'repo', ...row })),
    cached.sources,
    undefined,
    [],
    cached.verifiedSources
  )
  expect(second.sessions[0].turnCount).toBe(1)
  expect(second.sessions[0].totalOutputTokens).toBe(3080)
})

it('updates checkpointed (>12KB) owner projections with deferred maxima and keeps integrity valid on reload', async () => {
  const owner = join(directory, 'a-large-owner.jsonl')
  const duplicate = join(directory, 'b-subagent.jsonl')
  const filler = Array.from({ length: 70 }, (_, index) => turn('lead', index + 2, 1, 1)).join('')
  await writeFile(owner, turn('lead', 1, 2, 10) + filler)
  await writeFile(duplicate, turn('sub', 1, 2, 3080))
  vi.mocked(listClaudeTranscriptFiles).mockResolvedValue([owner, duplicate])
  const rows = [{ worktreeId: 'repo::wt', path: join(directory, 'wt'), displayName: 'wt' }]
  const ref = {
    path: join(directory, 'large-sources.json'),
    schemaVersion: 7,
    worktreeFingerprint: getUsageWorktreeFingerprint(new Map([['repo', rows]]))
  }

  const first = await scanClaudeUsageFiles(
    rows.map((row) => ({ repoId: 'repo', ...row })),
    [],
    undefined,
    []
  )
  const ownerProjection = first.processedFiles.find((file) => file.path === owner)
  expect(ownerProjection?.parseResumeState).not.toBeNull()
  expect(first.sessions[0].totalOutputTokens).toBe(3080 + 70)

  // Persisted checkpointed owner must pass projectionIntegrity check and preserve promoted count on warm reuse.
  await writeClaudeUsageSourceCache(ref, first.processedFiles)
  const cached = await readClaudeUsageSourceCache(ref)
  expect(
    normalizeClaudeUsageSourceFiles(cached.sources, cached.verifiedSources).resumable.size
  ).toBe(1)
  const second = await scanClaudeUsageFiles(
    rows.map((row) => ({ repoId: 'repo', ...row })),
    cached.sources,
    undefined,
    [],
    cached.verifiedSources
  )
  expect(second.sessions[0].totalOutputTokens).toBe(3080 + 70)
  expect(second.processedFiles.find((file) => file.path === owner)).toBe(
    cached.sources.find((file) => file.path === owner)
  )
})
