import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { scanPiUsageFiles } from './scanner'

// A parser break here silently reports the wrong spend for gateway-billed users.
describe('scanPiUsageFiles cost', () => {
  it('folds cache reads and writes into input and keeps the per-response cost', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-pi-usage-'))
    try {
      const bucket = join(root, '--repo-app--')
      await mkdir(bucket)
      const entries = [
        {
          type: 'session',
          id: 'ses_1',
          timestamp: '2026-12-01T12:00:00.000Z',
          cwd: '/repo/app'
        },
        { type: 'model_change', provider: 'radius', modelId: 'm-1' },
        {
          type: 'message',
          id: 'a1',
          timestamp: '2026-12-01T12:00:05.000Z',
          message: {
            role: 'assistant',
            provider: 'radius',
            model: 'm-1',
            usage: {
              input: 100,
              output: 20,
              cacheRead: 300,
              cacheWrite: 50,
              reasoning: 5,
              totalTokens: 470,
              cost: {
                input: 0.1,
                output: 0.2,
                cacheRead: 0.003,
                cacheWrite: 0.004,
                total: 0.307,
                totalFromProvider: false
              }
            }
          }
        },
        {
          type: 'message',
          id: 'a2',
          timestamp: '2026-12-01T12:01:00.000Z',
          message: {
            role: 'assistant',
            provider: 'radius',
            model: 'm-1',
            usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15 }
          }
        }
      ]
      const log = join(bucket, '2026-12-01T12-00-00-000Z_ses_1.jsonl')
      await writeFile(log, entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n')

      const result = await scanPiUsageFiles([], [], undefined, root)

      expect(result.dailyAggregates).toHaveLength(1)
      expect(result.dailyAggregates[0]).toMatchObject({
        day: '2026-12-01',
        eventCount: 2,
        inputTokens: 460,
        cachedInputTokens: 300,
        outputTokens: 25,
        reasoningOutputTokens: 5,
        totalTokens: 485,
        estimatedCostUsd: 0.307,
        unpricedEvents: 1
      })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
