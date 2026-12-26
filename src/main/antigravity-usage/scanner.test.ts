import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { scanAntigravityUsageFiles } from './scanner'

const dirs: string[] = []

async function writeTranscript(home: string, id: string, lines: unknown[]): Promise<void> {
  const logs = join(home, 'brain', id, '.system_generated', 'logs')
  await mkdir(logs, { recursive: true })
  const body = lines.map((line) => (typeof line === 'string' ? line : JSON.stringify(line)))
  await writeFile(join(logs, 'transcript.jsonl'), `${body.join('\n')}\n`)
}

const response = (step: number, tokens: Record<string, number>) => ({
  step_index: step,
  source: 'MODEL',
  type: 'PLANNER_RESPONSE',
  created_at: '2026-05-01T10:00:00.000Z',
  model: 'gemini-test',
  ...tokens
})

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('scanAntigravityUsageFiles', () => {
  it('counts each conversation once across standalone and Orca-managed homes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agy-usage-'))
    dirs.push(root)
    const standalone = join(root, '.gemini', 'antigravity-cli')
    const slots = join(root, 'userData', 'agy-sessions')
    const full = [
      { type: 'USER_INPUT', created_at: '2026-05-01T09:59:00.000Z', content: 'hi' },
      response(1, { input_tokens: 100, cache_read_tokens: 50, output_tokens: 20 }),
      '{"type":"PLANNER_RESPONSE", broken',
      // A rewritten step keeps only its final counters.
      response(2, { input_tokens: 10, output_tokens: 5 }),
      response(2, {
        input_tokens: 30,
        cache_read_tokens: 0,
        output_tokens: 7,
        thinking_output_tokens: 3
      })
    ]
    await writeTranscript(standalone, 'conv-a', full)
    // A shorter copy of the same conversation in a chat slot must not double count.
    await writeTranscript(join(slots, 'slot-1'), 'conv-a', full.slice(0, 2))
    await writeTranscript(join(slots, 'slot-2'), 'conv-b', [
      response(1, { input_tokens: 1, output_tokens: 1 })
    ])
    await mkdir(join(slots, 'slot-3', 'brain', 'conv-missing'), { recursive: true })

    const result = await scanAntigravityUsageFiles(
      [],
      [],
      undefined,
      { homes: [], slotRoots: [slots] },
      root
    )

    expect(result.processedFiles.map((file) => file.path)).toEqual([
      join(standalone, 'brain', 'conv-a', '.system_generated', 'logs', 'transcript.jsonl'),
      join(slots, 'slot-2', 'brain', 'conv-b', '.system_generated', 'logs', 'transcript.jsonl')
    ])
    const byId = new Map(result.sessions.map((session) => [session.sessionId, session]))
    expect(byId.get('conv-a')).toMatchObject({
      eventCount: 2,
      totalInputTokens: 180,
      totalCachedInputTokens: 50,
      totalOutputTokens: 27,
      totalReasoningOutputTokens: 3,
      totalTokens: 207,
      primaryModel: 'gemini-test'
    })
    expect(byId.get('conv-b')?.totalTokens).toBe(2)

    const again = await scanAntigravityUsageFiles(
      [],
      result.processedFiles,
      undefined,
      { homes: [], slotRoots: [slots] },
      root
    )
    expect(again.sessions).toEqual(result.sessions)
  })

  it('drops a step whose final counters are zero', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agy-usage-'))
    dirs.push(root)
    await writeTranscript(join(root, '.gemini', 'antigravity-cli'), 'conv-a', [
      response(1, { input_tokens: 10, output_tokens: 5 }),
      response(1, { input_tokens: 0, output_tokens: 0 }),
      response(2, { input_tokens: 1, output_tokens: 1 })
    ])
    const { sessions } = await scanAntigravityUsageFiles([], [], undefined, undefined, root)
    expect(sessions[0]).toMatchObject({ eventCount: 1, totalTokens: 2 })
  })

  it('attributes a conversation by opening prompt only when one legacy history row matches', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agy-usage-'))
    dirs.push(root)
    const home = join(root, '.gemini', 'antigravity-cli')
    const timestamp = '2026-05-01T09:59:00.000Z'
    const prompt = (content: string) => ({
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      created_at: timestamp,
      content
    })
    const usage = response(1, { input_tokens: 1, output_tokens: 1 })
    await writeTranscript(home, 'unique', [prompt('fix the login'), usage])
    await writeTranscript(home, 'ambiguous', [prompt('continue'), usage])
    const rows = [
      { display: 'fix the login', workspace: '/work/app', timestamp },
      { display: 'continue', workspace: '/work/app', timestamp },
      { display: 'continue', workspace: '/work/other', timestamp }
    ]
    await writeFile(
      join(home, 'history.jsonl'),
      rows.map((row) => `${JSON.stringify(row)}\n`).join('')
    )

    const { sessions } = await scanAntigravityUsageFiles([], [], undefined, undefined, root)
    expect(
      Object.fromEntries(
        sessions.map((session) => [session.sessionId, session.primaryProjectLabel])
      )
    ).toEqual({ unique: 'work/app', ambiguous: 'Unknown location' })
  })

  it('retries project attribution after a failed history read without reparsing settled files', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agy-usage-'))
    dirs.push(root)
    const home = join(root, '.gemini', 'antigravity-cli')
    await writeTranscript(home, 'conv-a', [response(1, { input_tokens: 1, output_tokens: 1 })])
    const scan = (previous: Parameters<typeof scanAntigravityUsageFiles>[1]) =>
      scanAntigravityUsageFiles([], previous, undefined, undefined, root)

    const absent = await scan([])
    expect((await scan(absent.processedFiles)).processedFiles[0]).toBe(absent.processedFiles[0])

    // A directory in place of the file makes the read fail without being absent.
    const history = join(home, 'history.jsonl')
    await mkdir(history)
    const failed = await scan([])
    expect(failed.sessions[0]).toMatchObject({
      totalTokens: 2,
      primaryProjectLabel: 'Unknown location'
    })

    await rm(history, { recursive: true })
    await writeFile(
      history,
      `${JSON.stringify({ conversationId: 'conv-a', workspace: '/work/app', timestamp: '2026-05-01T10:00:00.000Z' })}\n`
    )
    const recovered = await scan(failed.processedFiles)
    expect(recovered.dailyAggregates[0].projectKey).toBe('cwd:/work/app')
    expect((await scan(recovered.processedFiles)).processedFiles[0]).toBe(
      recovered.processedFiles[0]
    )
  })
})
