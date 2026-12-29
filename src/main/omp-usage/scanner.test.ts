import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { scanOmpUsageFiles } from './scanner'

const PARENT_ID = '01a28947-9d7a-73d7-95ee-bf80e4551fba'
const FORK_ID = '01a28947-0000-73d7-95ee-bf80e4551fba'

let root: string
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-omp-usage-scan-')))
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

function assistantTurn(timestamp: string, cost: number): object {
  return {
    type: 'message',
    timestamp,
    message: {
      role: 'assistant',
      model: 'claude-opus-5-5',
      usage: {
        input: 100,
        output: 50,
        cacheRead: 1000,
        cacheWrite: 10,
        reasoningTokens: 20,
        cost: { total: cost }
      }
    }
  }
}

function writeTranscript(path: string, cwd: string, entries: object[]): void {
  const header = { type: 'session', version: 3, id: 'ignored', cwd }
  writeFileSync(path, `${[header, ...entries].map((entry) => JSON.stringify(entry)).join('\n')}\n`)
}

describe('scanOmpUsageFiles', () => {
  it('rolls subagents into their parent, maps cache buckets into input, and counts fork copies once', async () => {
    const worktreePath = join(root, 'repo', 'wt-1')
    const bucket = join(root, 'sessions', '-repo-wt-1')
    const parentStem = `2026-12-18T13-11-41-690Z_${PARENT_ID}`
    mkdirSync(worktreePath, { recursive: true })
    mkdirSync(join(bucket, parentStem), { recursive: true })
    const turn = assistantTurn('2026-12-18T13:12:00.000Z', 0.25)
    const sideCall = {
      type: 'model_usage',
      timestamp: '2026-12-18T13:13:00.000Z',
      model: 'claude-haiku-5-5',
      usage: { input: 7, output: 3, cacheRead: 0, cacheWrite: 0, cost: { total: 0.01 } }
    }
    writeTranscript(join(bucket, `${parentStem}.jsonl`), worktreePath, [turn, sideCall])
    writeTranscript(join(bucket, parentStem, 'Explore.jsonl'), worktreePath, [
      assistantTurn('2026-12-18T13:14:00.000Z', 0.5)
    ])
    // A fork copies the parent's history before continuing on its own.
    writeTranscript(join(bucket, `2026-12-18T14-00-00-000Z_${FORK_ID}.jsonl`), worktreePath, [
      turn,
      assistantTurn('2026-12-18T14:01:00.000Z', 1),
      // Same time and counts as the parent's side call, but a different call: model and cost differ.
      {
        ...sideCall,
        model: 'claude-sonnet-5-5',
        usage: { ...sideCall.usage, cost: { total: 0.02 } }
      }
    ])

    const result = await scanOmpUsageFiles(
      [{ repoId: 'repo-1', worktreeId: 'wt-1', path: worktreePath, displayName: 'wt-1' }],
      [],
      undefined,
      [join(root, 'sessions')]
    )

    const sessions = Object.fromEntries(result.sessions.map((s) => [s.sessionId, s]))
    expect(Object.keys(sessions).sort()).toEqual([PARENT_ID, FORK_ID].sort())
    expect(sessions[PARENT_ID]).toMatchObject({
      eventCount: 3,
      primaryWorktreeId: 'wt-1',
      totalInputTokens: 1110 + 1110 + 7,
      totalCachedInputTokens: 1010 + 1010,
      totalOutputTokens: 103,
      totalReasoningOutputTokens: 40,
      totalTokens: 1160 + 1160 + 10,
      cacheWriteInputTokens: 20
    })
    expect(sessions[PARENT_ID].estimatedCostUsd).toBeCloseTo(0.76)
    expect(sessions[FORK_ID]).toMatchObject({ eventCount: 2 })
    expect(sessions[FORK_ID].estimatedCostUsd).toBeCloseTo(1.02)
  })

  it("leaves Pi's own logs out of a folder both agents write to", async () => {
    const piBucket = join(root, 'sessions', '--repo--')
    const ompBucket = join(root, 'sessions', '-repo')
    mkdirSync(piBucket, { recursive: true })
    mkdirSync(ompBucket, { recursive: true })
    const piModel = { type: 'model_change', provider: 'anthropic', modelId: 'claude-opus-5-5' }
    const ompTurn = (timestamp: string): object => ({
      ...assistantTurn(timestamp, 1),
      runtime: { version: '19.8.16' }
    })
    const piTurn = assistantTurn('2026-12-18T10:00:00.000Z', 0.25)
    writeTranscript(join(piBucket, '2026-12-18T10-00-00-000Z_pi.jsonl'), '/repo', [piModel, piTurn])
    // OMP resumed this Pi log, so its first OMP-only record follows Pi's usage.
    writeTranscript(join(piBucket, '2026-12-18T11-00-00-000Z_resumed.jsonl'), '/repo', [
      piModel,
      assistantTurn('2026-12-18T11:00:00.000Z', 0.25),
      ompTurn('2026-12-18T11:01:00.000Z')
    ])
    // An OMP fork copies the Pi log's response, which is still Pi's.
    writeTranscript(join(ompBucket, '2026-12-18T12-00-00-000Z_fork.jsonl'), '/repo', [
      piModel,
      piTurn,
      ompTurn('2026-12-18T12:00:00.000Z')
    ])
    const eventCounts = async (): Promise<Record<string, number>> => {
      const { sessions } = await scanOmpUsageFiles([], [], undefined, [join(root, 'sessions')])
      return Object.fromEntries(sessions.map((s) => [s.sessionId.split('_')[1], s.eventCount]))
    }

    vi.stubEnv('PI_CODING_AGENT_DIR', root)
    expect(await eventCounts()).toEqual({ resumed: 2, fork: 1 })

    // Older OMP versions wrote logs with no OMP-only record; in OMP's own folder those still count.
    vi.stubEnv('PI_CODING_AGENT_DIR', join(root, 'elsewhere'))
    expect(await eventCounts()).toEqual({ pi: 1, resumed: 2, fork: 1 })
  })
})
