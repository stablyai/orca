import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Database from '../sqlite/sync-database'
import * as jsonlOffsets from '../usage/source-input/jsonl/jsonl-line-offsets'
import { scanAntigravityUsageFiles } from './scanner'

let tempRoots: string[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(tempRoots.map((root) => rm(root, { recursive: true, force: true })))
  tempRoots = []
})

async function createTempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'orca-agy-usage-'))
  tempRoots.push(root)
  return root
}

function writeSummariesDb(
  dbPath: string,
  rows: {
    conversation_id: string
    workspace_uris: string
    parent_conversation_id?: string | null
  }[]
): void {
  const db = new Database(dbPath)
  try {
    db.exec(
      'CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, workspace_uris TEXT, parent_conversation_id TEXT)'
    )
    const stmt = db.prepare(
      'INSERT INTO conversation_summaries (conversation_id, workspace_uris, parent_conversation_id) VALUES (?, ?, ?)'
    )
    for (const row of rows) {
      stmt.run(row.conversation_id, row.workspace_uris, row.parent_conversation_id ?? null)
    }
  } finally {
    db.close()
  }
}

function plannerLine(stepIndex: number, input: number, cache: number, output: number): string {
  return JSON.stringify({
    step_index: stepIndex,
    type: 'PLANNER_RESPONSE',
    status: 'DONE',
    created_at: '2026-12-31T10:00:00Z',
    model: 'gemini-4-hydrogen-medium',
    input_tokens: input,
    cache_read_tokens: cache,
    output_tokens: output
  })
}

describe('scanAntigravityUsageFiles', () => {
  it('deduplicates (conversation_id, step_index) across transcript.jsonl and transcript_full.jsonl', async () => {
    const root = await createTempRoot()
    const cliBrainDir = join(root, 'cli', 'brain')
    const logsDir = join(cliBrainDir, 'conv-dup', '.system_generated', 'logs')
    await mkdir(logsDir, { recursive: true })

    await writeFile(join(logsDir, 'transcript.jsonl'), `${plannerLine(0, 100, 200, 50)}\n`)
    await writeFile(
      join(logsDir, 'transcript_full.jsonl'),
      `${plannerLine(0, 100, 200, 50)}\n${plannerLine(1, 300, 0, 25)}\n`
    )

    const result = await scanAntigravityUsageFiles([], [], undefined, { cliBrainDir })

    expect(result.sessions).toHaveLength(1)
    expect(result.sessions[0]).toMatchObject({
      sessionId: 'conv-dup',
      eventCount: 2,
      totalInputTokens: 400,
      totalCachedInputTokens: 200,
      totalOutputTokens: 75,
      totalTokens: 675
    })
  })

  it('attributes sessions to Orca worktrees via conversation_summaries.db and rescans on growth', async () => {
    const root = await createTempRoot()
    const cliRoot = join(root, 'cli')
    const cliBrainDir = join(cliRoot, 'brain')
    const slotsDir = join(root, 'agy-sessions')
    const slotRoot = join(slotsDir, 'slot-1')
    const slotLogsDir = join(slotRoot, 'brain', 'conv-orca', '.system_generated', 'logs')
    const worktreePath = join(root, 'repos', 'orca-wt')

    await mkdir(cliBrainDir, { recursive: true })
    await mkdir(slotLogsDir, { recursive: true })
    await mkdir(worktreePath, { recursive: true })

    writeSummariesDb(join(slotRoot, 'conversation_summaries.db'), [
      {
        conversation_id: 'conv-orca',
        workspace_uris: JSON.stringify([pathToFileURL(worktreePath).href])
      }
    ])

    const transcriptPath = join(slotLogsDir, 'transcript.jsonl')
    await writeFile(transcriptPath, `${plannerLine(0, 120, 80, 20)}\n`)

    const worktrees = [
      {
        worktreeId: 'wt-1',
        repoId: 'repo-1',
        path: worktreePath,
        displayName: 'orca-wt'
      }
    ]

    const first = await scanAntigravityUsageFiles(worktrees, [], undefined, {
      cliBrainDir,
      sessionSlotsDirs: [slotsDir]
    })

    expect(first.sessions).toHaveLength(1)
    expect(first.sessions[0]).toMatchObject({
      sessionId: 'conv-orca',
      primaryWorktreeId: 'wt-1',
      primaryProjectLabel: 'orca-wt',
      totalTokens: 220
    })

    // Append another step and verify incremental rescan picks it up.
    await writeFile(
      transcriptPath,
      `${plannerLine(0, 120, 80, 20)}\n${plannerLine(1, 50, 0, 10)}\n`
    )

    const second = await scanAntigravityUsageFiles(worktrees, first.processedFiles, undefined, {
      cliBrainDir,
      sessionSlotsDirs: [slotsDir]
    })

    expect(second.sessions).toHaveLength(1)
    expect(second.sessions[0]).toMatchObject({
      eventCount: 2,
      totalTokens: 280
    })
  })

  it('deduplicates repeated step_index within the same transcript file', async () => {
    const root = await createTempRoot()
    const cliBrainDir = join(root, 'cli', 'brain')
    const logsDir = join(cliBrainDir, 'conv-same-file', '.system_generated', 'logs')
    await mkdir(logsDir, { recursive: true })

    await writeFile(
      join(logsDir, 'transcript.jsonl'),
      `${plannerLine(0, 100, 200, 50)}\n${plannerLine(0, 100, 200, 50)}\n${plannerLine(1, 50, 0, 10)}\n`
    )

    const result = await scanAntigravityUsageFiles([], [], undefined, { cliBrainDir })

    expect(result.sessions).toHaveLength(1)
    expect(result.sessions[0]).toMatchObject({
      sessionId: 'conv-same-file',
      eventCount: 2,
      totalTokens: 410
    })
  })

  it('reclaims deferred events when an owning transcript is truncated and releases keys', async () => {
    const root = await createTempRoot()
    const cliBrainDir = join(root, 'cli', 'brain')
    const logsDir = join(cliBrainDir, 'conv-reclaim', '.system_generated', 'logs')
    await mkdir(logsDir, { recursive: true })

    const compactPath = join(logsDir, 'transcript.jsonl')
    const fullPath = join(logsDir, 'transcript_full.jsonl')
    await writeFile(compactPath, `${plannerLine(0, 100, 50, 20)}\n${plannerLine(1, 80, 0, 10)}\n`)
    await writeFile(fullPath, `${plannerLine(0, 100, 50, 20)}\n${plannerLine(1, 80, 0, 10)}\n`)

    const first = await scanAntigravityUsageFiles([], [], undefined, { cliBrainDir })
    expect(first.sessions[0]).toMatchObject({ eventCount: 2, totalTokens: 260 })

    // Truncate transcript.jsonl so it only keeps step 1, releasing step 0 back to unchanged transcript_full.jsonl.
    await writeFile(compactPath, `${plannerLine(1, 80, 0, 10)}\n`)

    const second = await scanAntigravityUsageFiles([], first.processedFiles, undefined, {
      cliBrainDir
    })
    expect(second.sessions).toHaveLength(1)
    expect(second.sessions[0]).toMatchObject({
      eventCount: 2,
      totalTokens: 260
    })
  })

  it('inherits workspace_uris from parent_conversation_id when child has empty workspace_uris', async () => {
    const root = await createTempRoot()
    const cliRoot = join(root, 'cli')
    const cliBrainDir = join(cliRoot, 'brain')
    const childLogsDir = join(cliBrainDir, 'conv-child', '.system_generated', 'logs')
    const worktreePath = join(root, 'repos', 'parent-wt')
    await mkdir(childLogsDir, { recursive: true })
    await mkdir(worktreePath, { recursive: true })

    writeSummariesDb(join(cliRoot, 'conversation_summaries.db'), [
      {
        conversation_id: 'conv-parent',
        workspace_uris: JSON.stringify([pathToFileURL(worktreePath).href])
      },
      {
        conversation_id: 'conv-child',
        workspace_uris: '[]',
        parent_conversation_id: 'conv-parent'
      }
    ])

    await writeFile(join(childLogsDir, 'transcript.jsonl'), `${plannerLine(0, 100, 25, 15)}\n`)

    const result = await scanAntigravityUsageFiles(
      [{ worktreeId: 'wt-parent', repoId: 'repo-1', path: worktreePath, displayName: 'parent-wt' }],
      [],
      undefined,
      { cliBrainDir }
    )

    expect(result.sessions).toHaveLength(1)
    expect(result.sessions[0]).toMatchObject({
      sessionId: 'conv-child',
      primaryWorktreeId: 'wt-parent',
      primaryProjectLabel: 'parent-wt',
      totalTokens: 140
    })
  })

  it('rolls back claimed event keys when parsing fails partway through so fallback transcript yields them', async () => {
    const root = await createTempRoot()
    const cliBrainDir = join(root, 'cli', 'brain')
    const logsDir = join(cliBrainDir, 'conv-partial', '.system_generated', 'logs')
    await mkdir(logsDir, { recursive: true })

    await writeFile(join(logsDir, 'transcript.jsonl'), `${plannerLine(0, 100, 50, 20)}\n`)
    await writeFile(join(logsDir, 'transcript_full.jsonl'), `${plannerLine(0, 100, 50, 20)}\n`)

    const originalVisit = jsonlOffsets.visitJsonlLinesFromOffset
    vi.spyOn(jsonlOffsets, 'visitJsonlLinesFromOffset').mockImplementation(
      async (filePath, offset, onLine) => {
        if (filePath.endsWith('transcript.jsonl')) {
          await onLine(plannerLine(0, 100, 50, 20), 0, true)
          throw new Error('EIO')
        }
        return originalVisit(filePath, offset, onLine)
      }
    )

    const result = await scanAntigravityUsageFiles([], [], undefined, { cliBrainDir })

    expect(result.sessions).toHaveLength(1)
    expect(result.sessions[0]).toMatchObject({
      sessionId: 'conv-partial',
      eventCount: 1,
      totalTokens: 170
    })
  })

  it('forces reparse on next scan when a deferred retry of an unchanged transcript fails', async () => {
    const root = await createTempRoot()
    const cliBrainDir = join(root, 'cli', 'brain')
    const logsDir = join(cliBrainDir, 'conv-retry-fail', '.system_generated', 'logs')
    await mkdir(logsDir, { recursive: true })

    const compactPath = join(logsDir, 'transcript.jsonl')
    const fullPath = join(logsDir, 'transcript_full.jsonl')
    await writeFile(compactPath, `${plannerLine(0, 100, 50, 20)}\n${plannerLine(1, 80, 0, 10)}\n`)
    await writeFile(fullPath, `${plannerLine(0, 100, 50, 20)}\n${plannerLine(1, 80, 0, 10)}\n`)

    const first = await scanAntigravityUsageFiles([], [], undefined, { cliBrainDir })
    expect(first.sessions[0]).toMatchObject({ eventCount: 2, totalTokens: 260 })

    // Truncate transcript.jsonl so step 0 is released, and fail the deferred retry of unchanged transcript_full.jsonl.
    await writeFile(compactPath, `${plannerLine(1, 80, 0, 10)}\n`)
    const originalVisit = jsonlOffsets.visitJsonlLinesFromOffset
    const spy = vi
      .spyOn(jsonlOffsets, 'visitJsonlLinesFromOffset')
      .mockImplementation(async (filePath, offset, onLine) => {
        if (filePath.endsWith('transcript_full.jsonl')) {
          throw new Error('EIO')
        }
        return originalVisit(filePath, offset, onLine)
      })

    const second = await scanAntigravityUsageFiles([], first.processedFiles, undefined, {
      cliBrainDir
    })
    expect(second.sessions[0]).toMatchObject({ eventCount: 1, totalTokens: 90 })

    // Next healthy scan must reparse unchanged transcript_full.jsonl and recover step 0.
    spy.mockRestore()
    const third = await scanAntigravityUsageFiles([], second.processedFiles, undefined, {
      cliBrainDir
    })
    expect(third.sessions).toHaveLength(1)
    expect(third.sessions[0]).toMatchObject({ eventCount: 2, totalTokens: 260 })
  })
})
