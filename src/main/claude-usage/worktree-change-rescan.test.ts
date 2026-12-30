import { rmSync } from 'node:fs'
import { mkdir, mkdtemp, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { scanClaudeUsageFiles } from './scanner'
import { normalizeClaudeUsageSourceFiles } from './persisted-projection-validation'
import { readClaudeUsageSourceCache, writeClaudeUsageSourceCache } from './persisted-source-cache'
import { listClaudeTranscriptFiles } from './transcript-file-discovery'
import { resolveUsageWorktreePaths } from '../usage/worktree-attribution/usage-worktree-resolver'
import {
  getUsageScanWorktreeFingerprint,
  getUsageWorktreeFingerprint
} from '../usage/worktree-attribution/usage-worktree-refs'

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

it.each([3, 4])(
  'preserves canonical ownership from projection v%i and repairs new literal alias attribution when the alias returns',
  async (version) => {
    const target = join(directory, 'target')
    await mkdir(target)
    const registrations = ['wt', 'twin'].map((id) => ({
      repoId: 'repo',
      worktreeId: id,
      path: join(directory, id),
      displayName: id
    }))
    const linkType = process.platform === 'win32' ? 'junction' : 'dir'
    for (const row of registrations) {
      await symlink(target, row.path, linkType)
    }
    const original = join(directory, 'original.jsonl')
    await writeFile(original, turn('original', 1, 100))
    vi.mocked(listClaudeTranscriptFiles).mockResolvedValue([original])
    async function scan(seedVersion?: number) {
      const rows = await resolveUsageWorktreePaths(registrations)
      const ref = {
        path: join(directory, 'sources.json'),
        schemaVersion: 7,
        worktreeFingerprint: getUsageScanWorktreeFingerprint(rows)
      }
      const cached = await readClaudeUsageSourceCache(ref, rows)
      const result = await scanClaudeUsageFiles(
        rows,
        cached.sources,
        undefined,
        [],
        cached.verifiedSources
      )
      // A reachable alias had the same canonical projection in v3.
      await writeClaudeUsageSourceCache(
        ref,
        seedVersion
          ? result.processedFiles.map((file) => ({ ...file, projectionVersion: seedVersion }))
          : result.processedFiles
      )
      return Object.fromEntries(
        result.sessions.map((session) => [session.sessionId, session.primaryWorktreeId])
      )
    }
    expect(await scan(version)).toEqual({ original: 'twin' })
    await unlink(registrations[0].path)
    const offline = join(directory, 'offline.jsonl')
    await writeFile(offline, turn('offline', 2, 100))
    vi.mocked(listClaudeTranscriptFiles).mockResolvedValue([original, offline])
    expect(await scan()).toEqual({ original: 'twin', offline: 'wt' })
    await symlink(target, registrations[0].path, linkType)
    expect(await scan()).toEqual({ original: 'twin', offline: 'twin' })
  }
)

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

it('hands shared turns to the fork when their owner is deleted between its stat and its read', async () => {
  const owner = join(directory, 'a-owner.jsonl')
  const fork = join(directory, 'b-fork.jsonl')
  await writeFile(owner, turn('original', 1, 100))
  await writeFile(fork, turn('fork', 1, 100))
  vi.mocked(listClaudeTranscriptFiles).mockResolvedValue([owner, fork])
  const first = await scanClaudeUsageFiles([])
  await writeFile(owner, turn('original', 1, 100) + turn('original', 2, 50))
  const second = await scanClaudeUsageFiles([], first.processedFiles, () =>
    rmSync(owner, { force: true })
  )
  expect(second.processedFiles.map((file) => file.path)).toEqual([fork])
  expect(second.dailyAggregates.map((day) => day.inputTokens)).toEqual([100])
})

it('counts usage with non-string IDs, cwd and model while still merging duplicates by UUID or message ID', async () => {
  const file = join(directory, 'demo.jsonl')
  const row = (id: unknown, input: number, fields: { requestId?: unknown; uuid?: unknown } = {}) =>
    `${JSON.stringify({
      type: 'assistant',
      sessionId: 'demo',
      timestamp: '2026-10-09T12:00:00.000Z',
      cwd: 42,
      message: { id, model: 42, usage: { input_tokens: input } },
      ...fields
    })}\n`
  await writeFile(
    file,
    row(42, 20, { uuid: 'fallback' }) +
      row(null, 10, { uuid: 'fallback' }) +
      row('42', 30, { requestId: 42 }) +
      row('42', 40) +
      row(null, 50, { uuid: 42 }) +
      row(null, 60, { uuid: '42' })
  )
  vi.mocked(listClaudeTranscriptFiles).mockResolvedValue([file])

  const result = await scanClaudeUsageFiles([], [], undefined, [])
  expect(result.sessions).toMatchObject([{ turnCount: 4, totalInputTokens: 170 }])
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
