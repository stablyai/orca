import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { scanMistralVibeUsage } from './scanner'

it('imports relative legacy and unified stores from registered workspace directories', async () => {
  const root = await mkdtemp(join(tmpdir(), 'vibe-relative-'))
  const home = join(root, 'account'),
    a = join(root, 'project-a'),
    b = join(root, 'project-b')
  try {
    await mkdir(home)
    await writeFile(
      join(home, 'config.toml'),
      '[session_logging]\nsave_dir="sessions"\n[models.m]\ninput_price=2\ncached_input_price=1\noutput_price=4\n'
    )
    const legacy = join(a, 'sessions', 'session_20260102_003000_11111111')
    await mkdir(legacy, { recursive: true })
    await writeFile(
      join(legacy, 'meta.json'),
      JSON.stringify({
        session_id: '11111111-1111-4111-8111-111111111111',
        start_time: '2026-01-02T00:30:00Z',
        end_time: '2026-01-02T00:31:00Z',
        environment: { working_directory: a },
        config: { active_model: 'm' },
        stats: { session_prompt_tokens: 20, session_cached_tokens: 5, session_completion_tokens: 0 }
      })
    )
    const store = join(b, 'sessions', 'unified', 'native'),
      generation = '0000000000000001'
    await mkdir(join(store, 'generations', generation), { recursive: true })
    await writeFile(
      join(store, 'CURRENT'),
      JSON.stringify({
        store_format: 'mistral.vibe.unified-session-store/v1',
        session_id: 'native',
        generation
      })
    )
    await writeFile(
      join(store, 'generations', generation, 'projection-state.json'),
      JSON.stringify({
        session_id: 'native',
        session_api: {
          agent_config: { workdir: b, completion: { model: 'm' } },
          turn_outcomes: { one: {}, two: {} }
        },
        snapshot: {
          session: {
            id: 'native',
            createdAt: Date.UTC(2026, 0, 2),
            updatedAt: Date.UTC(2026, 0, 2, 1),
            tokenUsage: { inputTokens: 30, cachedInputTokens: 10, outputTokens: 0 }
          }
        }
      })
    )
    const refs = [a, b].map((path, i) => ({
      path,
      repoId: 'repo',
      worktreeId: String(i),
      displayName: String(i)
    }))
    const cold = await scanMistralVibeUsage(refs, [home], undefined, [], root)
    expect(
      cold.sessions
        .map((row) => [row.totalTokens, row.totalCachedInputTokens, row.primaryWorktreeId])
        .sort()
    ).toEqual([
      [20, 5, '0'],
      [30, 10, '1']
    ])
    expect(cold.sessions.reduce((sum, row) => sum + row.estimatedCostUsd, 0)).toBeCloseTo(
      0.000085,
      12
    )
    const warm = await scanMistralVibeUsage(
      [...refs, refs[0]],
      [home],
      undefined,
      cold.processedFiles,
      root
    )
    expect(warm.sessions).toEqual(cold.sessions)
    expect(warm.dailyAggregates).toEqual(cold.dailyAggregates)
    const config = join(home, 'config.toml')
    await writeFile(config, '[session_logging')
    const rejected = await scanMistralVibeUsage(refs, [home], undefined, warm.processedFiles, root)
    expect(rejected.scanWarning).toContain(home)
    expect(rejected.sessions.map((row) => row.totalTokens).sort()).toEqual([20, 30])
    await writeFile(config, '[session_logging]\nsave_dir="sessions"\n')
    const removed = await scanMistralVibeUsage(
      [refs[1]],
      [home],
      undefined,
      rejected.processedFiles,
      root
    )
    expect(removed.sessions.map((row) => row.totalTokens)).toEqual([30])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
