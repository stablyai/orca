import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { scanKiroUsageFiles } from './scanner'

describe('scanKiroUsageFiles', () => {
  it('updates a turn model when reasoningModelId arrives without numeric credits', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kiro-scanner-test-'))
    try {
      const sessionDir = join(root, 'workspace-1', 'sess_11111111-2222-3333-4444-555555555555')
      await mkdir(sessionDir, { recursive: true })
      await writeFile(
        join(sessionDir, 'session.json'),
        JSON.stringify({ cwd: '/tmp/repo', modelId: 'claude-sonnet-4' }),
        'utf8'
      )
      const lines = [
        JSON.stringify({
          timestamp: '2026-12-28T00:00:00.000Z',
          payload: { type: 'turn_start', turnId: 'turn-1' }
        }),
        JSON.stringify({
          timestamp: '2026-12-28T00:00:01.000Z',
          payload: {
            type: 'assistant',
            turnId: 'turn-1',
            reasoningModelId: 'qdev::claude-opus-5-5'
          }
        })
      ]
      await writeFile(join(sessionDir, 'messages.jsonl'), `${lines.join('\n')}\n`, 'utf8')

      const result = await scanKiroUsageFiles([], [], undefined, [root])
      expect(result.processedFiles).toHaveLength(1)
      expect(result.processedFiles[0]?.turns).toEqual([
        {
          key: 'turn-1',
          timestamp: '2026-12-28T00:00:00.000Z',
          model: 'claude-opus-5-5',
          credits: null
        }
      ])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
