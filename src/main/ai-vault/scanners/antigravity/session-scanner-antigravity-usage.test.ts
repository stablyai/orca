import { mkdtemp, rm, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { scanAiVaultSessions } from '../../session-scanner'
import {
  isolatedScanRoots,
  writeAntigravityTranscript,
  writeJsonlFile
} from '../../scanner-fixtures/session-scanner-test-fixtures'
import { createAntigravitySessionResumeState } from './session-scanner-antigravity-parser'

describe('Antigravity transcript usage', () => {
  it('caps Antigravity sessions after selecting their source, not newer unrelated candidates', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-antigravity-depth-'))
    const roots = isolatedScanRoots(root)
    try {
      for (const [id, timestamp] of [
        ['older', '2026-12-01T10:00:00Z'],
        ['recent', '2026-12-02T10:00:00Z']
      ]) {
        const path = await writeAntigravityTranscript(roots.antigravityBrainDir, id!, [
          { source: 'USER_EXPLICIT', type: 'USER_INPUT', content: id, created_at: timestamp },
          {
            source: 'MODEL',
            type: 'PLANNER_RESPONSE',
            input_tokens: 30,
            output_tokens: 10,
            cache_read_tokens: 90
          }
        ])
        await utimes(path, new Date(timestamp!), new Date(timestamp!))
      }
      for (let index = 0; index < 3; index++) {
        const path = join(roots.claudeProjectsDir, 'project', `claude-${index}.jsonl`)
        await writeJsonlFile(path, [
          {
            type: 'user',
            sessionId: `claude-${index}`,
            cwd: root,
            timestamp: '2026-12-03T10:00:00Z',
            message: { role: 'user', content: 'Newer session' }
          }
        ])
        await utimes(path, new Date('2026-12-03T10:00:00Z'), new Date('2026-12-03T10:00:00Z'))
      }
      const result = await scanAiVaultSessions({
        ...roots,
        includeAntigravityIdeSessions: true,
        agent: 'antigravity',
        limit: 1
      })
      expect(result.sessions.map((session) => session.sessionId)).toEqual(['recent'])
      expect(result.sessions[0]?.antigravityTokenUsage).toEqual({
        inputTokens: 30,
        outputTokens: 10,
        cacheReadTokens: 90,
        modelSteps: 1
      })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('counts metered model steps once across a resumed parser fold', async () => {
    const state = createAntigravitySessionResumeState({
      path: '/home/test/brain/s1/.system_generated/logs/transcript.jsonl',
      mtimeMs: 1,
      modifiedAt: '2026-12-09T11:00:00.000Z'
    })
    state.consumeLine(
      JSON.stringify({
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        content: 'Sample prompt'
      })
    )
    state.consumeLine(
      JSON.stringify({
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        content: 'Sample answer',
        input_tokens: 30,
        output_tokens: 10,
        cache_read_tokens: 90
      })
    )
    const resumed = state.clone()
    resumed.consumeLine(
      JSON.stringify({
        source: 'SYSTEM',
        type: 'CHECKPOINT',
        input_tokens: 30,
        output_tokens: 10,
        cache_read_tokens: 90
      })
    )
    resumed.consumeLine(
      JSON.stringify({
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        content: 'Unmetered response',
        input_tokens: 20,
        output_tokens: 5
      })
    )
    resumed.consumeLine(
      JSON.stringify({
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        content: 'Another reply',
        input_tokens: 40,
        output_tokens: 5,
        cache_read_tokens: 0
      })
    )

    expect(await resumed.finalize('linux')).toMatchObject({
      totalTokens: 175,
      antigravityTokenUsage: {
        inputTokens: 70,
        outputTokens: 15,
        cacheReadTokens: 90,
        modelSteps: 2
      }
    })
    expect(await state.finalize('linux')).toMatchObject({ totalTokens: 130 })
  })
})
