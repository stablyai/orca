import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { scanMistralVibeUsage } from './scanner'
import { readVibeSession } from './session-reader'
import { VibeLiveUsage, readVibeLiveUsage } from './live-usage'

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function root(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'vibe-analytics-'))
  roots.push(directory)
  return directory
}

async function save(
  home: string,
  id: string,
  input: number,
  output: number,
  cached: number,
  updatedAt: number
) {
  const directory = join(home, 'logs', 'session', 'unified', id)
  const generation = '0000000000000001'
  await mkdir(join(directory, 'generations', generation), { recursive: true })
  await writeFile(
    join(directory, 'CURRENT'),
    JSON.stringify({
      store_format: 'mistral.vibe.unified-session-store/v1',
      session_id: id,
      generation
    })
  )
  await writeFile(
    join(directory, 'generations', generation, 'projection-state.json'),
    JSON.stringify({
      session_id: id,
      session_api: {
        agent_config: { workdir: home, completion: { model: 'mistral-large' } },
        turn_outcomes: { turn1: {} }
      },
      snapshot: {
        session: {
          id,
          createdAt: 1796817600000,
          updatedAt,
          tokenUsage: { inputTokens: input, outputTokens: output, cachedInputTokens: cached }
        }
      }
    })
  )
  return directory
}

it('replaces copied session snapshots instead of summing them, including cache only once', async () => {
  const home = await root()
  const copy = await root()
  await save(home, 'one', 100, 20, 60, 1796817600000)
  await save(copy, 'one', 200, 30, 150, 1796821200000)
  await save(home, 'two', 50, 10, 0, 1796817600000)
  const result = await scanMistralVibeUsage([], [home, copy, home])
  expect(result.sessions.map((session) => [session.sessionId, session.totalTokens])).toEqual([
    ['one', 230],
    ['two', 60]
  ])
  expect(result.dailyAggregates.reduce((sum, day) => sum + day.totalTokens, 0)).toBe(290)
  expect(result.dailyAggregates.reduce((sum, day) => sum + day.cachedInputTokens, 0)).toBe(150)
  expect(result.sessions[0].primaryModel).toBe('mistral-large')
  expect(result.sessions[0].eventCount).toBe(1)
})

it('rejects a generation pointer that escapes the session directory', async () => {
  const home = await root()
  const directory = await save(home, 'one', 100, 20, 0, 1796817600000)
  await writeFile(
    join(directory, 'CURRENT'),
    JSON.stringify({
      store_format: 'mistral.vibe.unified-session-store/v1',
      session_id: 'one',
      generation: '../../outside'
    })
  )
  await expect(readVibeSession(directory)).rejects.toThrow()
})

it('persists per-turn model usage across restarts without recounting snapshots or losing spent tokens on rewind', async () => {
  const home = await root()
  const failed = (error: unknown) => {
    throw error
  }
  const usage = new VibeLiveUsage(home, failed)
  usage.seed('one', { inputTokens: 100, outputTokens: 20, cachedInputTokens: 60 })
  const observation = {
    sessionId: 'one',
    turnId: 'turn2',
    model: 'devstral',
    cwd: home,
    at: 1796904000000,
    counts: { inputTokens: 200, outputTokens: 30, cachedInputTokens: 90 }
  }
  usage.record(observation)
  usage.record(observation)
  usage.seed('one', { inputTokens: 100, outputTokens: 20, cachedInputTokens: 60 })
  usage.record(observation)
  await usage.drain()
  const resumed = new VibeLiveUsage(home, failed)
  resumed.seed('one', observation.counts)
  resumed.record({
    ...observation,
    turnId: 'turn3',
    model: 'mistral-large',
    at: 1796990400000,
    counts: { inputTokens: 240, outputTokens: 40, cachedInputTokens: 100 }
  })
  await resumed.drain()
  expect(
    (await readVibeLiveUsage(home)).map((row) => row.totalTokens).sort((a, b) => a - b)
  ).toEqual([50, 110])
  await save(home, 'one', 240, 40, 100, 1796990400000)
  const scanned = await scanMistralVibeUsage([], [home, home])
  expect(scanned.sessions.map((session) => [session.sessionId, session.totalTokens])).toEqual([
    ['one', 280]
  ])
  expect(scanned.dailyAggregates.reduce((sum, day) => sum + day.cachedInputTokens, 0)).toBe(100)
  expect(scanned.dailyAggregates.reduce((sum, day) => sum + day.totalTokens, 0)).toBe(280)
  await save(home, 'one', 100, 20, 60, 1796990400000)
  expect((await scanMistralVibeUsage([], [home])).sessions[0].totalTokens).toBe(160)
})

it('counts one turn across model switches and midnight while keeping each token delta in its bucket', async () => {
  const home = await root()
  const usage = new VibeLiveUsage(home, (error) => {
    throw error
  })
  const at = new Date(2026, 11, 8, 23, 58).getTime()
  usage.seed('example', { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 })
  for (const [minutes, model] of [
    [0, 'first'],
    [1, 'second'],
    [3, 'first']
  ] as const) {
    usage.record({
      sessionId: 'example',
      turnId: 'one-turn',
      cwd: home,
      model,
      at: at + minutes * 60_000,
      counts: {
        inputTokens: 10 * (minutes + 1),
        outputTokens: minutes + 1,
        cachedInputTokens: minutes + 1
      }
    })
  }
  await usage.drain()
  const result = await scanMistralVibeUsage([], [home])
  expect(result.sessions[0]).toMatchObject({
    eventCount: 1,
    totalTokens: 44,
    totalCachedInputTokens: 4
  })
  expect(
    result.dailyAggregates
      .map((row) => [row.day, row.model, row.totalTokens, row.eventCount])
      .sort()
  ).toEqual([
    ['2026-12-08', 'first', 11, 1],
    ['2026-12-08', 'second', 11, 0],
    ['2026-12-09', 'first', 22, 0]
  ])
})
