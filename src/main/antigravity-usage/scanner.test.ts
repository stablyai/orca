import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import Database from '../sqlite/sync-database'
import { scanAntigravityUsageFiles } from './scanner'

let tempRoots: string[] = []

afterEach(async () => {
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
  rows: { conversation_id: string; workspace_uris: string }[]
): void {
  const db = new Database(dbPath)
  try {
    db.exec(
      'CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, workspace_uris TEXT)'
    )
    const stmt = db.prepare(
      'INSERT INTO conversation_summaries (conversation_id, workspace_uris) VALUES (?, ?)'
    )
    for (const row of rows) {
      stmt.run(row.conversation_id, row.workspace_uris)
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
})
