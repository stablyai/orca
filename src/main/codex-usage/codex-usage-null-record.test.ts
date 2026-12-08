import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { parseCodexUsageFile } from './codex-rollout-file-parse'

it('continues counting valid usage across a null rollout record', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-codex-null-record-'))
  try {
    const filePath = join(directory, 'session.jsonl')
    const usage = (timestamp: string, input: number, output: number) => ({
      timestamp,
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: {
          total_token_usage: {
            input_tokens: input,
            output_tokens: output,
            total_tokens: input + output
          }
        }
      }
    })
    const content = [
      usage('2026-12-08T00:00:00Z', 100, 20),
      null,
      usage('2026-12-08T00:01:00Z', 150, 30)
    ]
      .map((record) => JSON.stringify(record))
      .join('\n')
    await writeFile(filePath, `${content}\n`)

    const result = await parseCodexUsageFile(filePath, () => null)

    expect(result.sessions).toMatchObject([
      {
        sessionId: 'session',
        eventCount: 2,
        totalInputTokens: 150,
        totalOutputTokens: 30,
        totalTokens: 180
      }
    ])
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
