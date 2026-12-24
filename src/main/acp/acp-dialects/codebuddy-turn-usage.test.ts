import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { parseCodebuddyTurnUsage, readCodebuddyTurnUsage } from './codebuddy-turn-usage'

const line = (rawUsage: unknown, role = 'assistant', timestamp = 1_000) =>
  JSON.stringify({ type: 'message', role, timestamp, providerData: { rawUsage } })

const SINCE = 1_000

it('reads the last assistant rawUsage, ignoring user lines and bad JSON', () => {
  const text = [
    line({ credit: 1, prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 }, 'user'),
    '{not json',
    line({
      credit: 0,
      prompt_tokens: 32670,
      completion_tokens: 124,
      total_tokens: 32794,
      original_credit: 0.6,
      quota: { percent: 48 }
    }),
    line({ credit: 2, prompt_tokens: 5, completion_tokens: 1 })
  ].join('\n')
  expect(parseCodebuddyTurnUsage(text, SINCE)).toEqual({
    credit: 2,
    promptTokens: 5,
    completionTokens: 1,
    totalTokens: 6
  })
})

it('returns undefined when no assistant rawUsage is present', () => {
  expect(parseCodebuddyTurnUsage('', SINCE)).toBeUndefined()
  expect(parseCodebuddyTurnUsage(line({ prompt_tokens: 1 }), SINCE)).toBeUndefined()
})

it('ignores an earlier assistant message when the last one has no usage', () => {
  const text = [
    line({ credit: 1, prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 }),
    JSON.stringify({ type: 'message', role: 'assistant', content: 'final', timestamp: 1_000 })
  ].join('\n')
  expect(parseCodebuddyTurnUsage(text, SINCE)).toBeUndefined()
})

it('rejects negative token counts and keeps zero counts valid', () => {
  expect(
    parseCodebuddyTurnUsage(
      line({ credit: 1, prompt_tokens: -1, completion_tokens: 2, total_tokens: 1 }),
      SINCE
    )
  ).toBeUndefined()
  expect(
    parseCodebuddyTurnUsage(
      line({ credit: 1, prompt_tokens: 5, completion_tokens: 2, total_tokens: -1 }),
      SINCE
    )
  ).toBeUndefined()
  const zero = line({ credit: 0, prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 })
  expect(parseCodebuddyTurnUsage(zero, SINCE)).toEqual({
    credit: 0,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0
  })
})

it('omits computed total tokens that overflow the journal finite bound', () => {
  const overflow = line({
    credit: 1,
    prompt_tokens: Number.MAX_VALUE,
    completion_tokens: Number.MAX_VALUE
  })
  expect(parseCodebuddyTurnUsage(overflow, SINCE)).toBeUndefined()
})

it('omits usage that cannot be bound to the current turn by timestamp', () => {
  const previousTurn = line(
    { credit: 1, prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
    'assistant',
    999
  )
  expect(parseCodebuddyTurnUsage(previousTurn, SINCE)).toBeUndefined()
  expect(parseCodebuddyTurnUsage(previousTurn, 999)).toEqual({
    credit: 1,
    promptTokens: 10,
    completionTokens: 2,
    totalTokens: 12
  })

  const noTimestamp = JSON.stringify({
    type: 'message',
    role: 'assistant',
    providerData: { rawUsage: { credit: 1, prompt_tokens: 10, completion_tokens: 2 } }
  })
  expect(parseCodebuddyTurnUsage(noTimestamp, SINCE)).toBeUndefined()
})

it('reads the session transcript from the launch config directory asynchronously', async () => {
  const configDir = await mkdtemp(join(tmpdir(), 'codebuddy-usage-'))
  const sessionId = '11111111-2222-3333-4444-555555555555'
  const env = { CODEBUDDY_CONFIG_DIR: configDir }
  try {
    const bucket = join(configDir, 'projects', 'bucket')
    await mkdir(bucket, { recursive: true })
    await writeFile(
      join(bucket, `${sessionId}.jsonl`),
      `${line({ credit: 1, prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 }, 'assistant', 2_000)}\n`
    )
    expect(await readCodebuddyTurnUsage(sessionId, env, { since: 1_000 })).toEqual({
      credit: 1,
      promptTokens: 10,
      completionTokens: 2,
      totalTokens: 12
    })
    expect(await readCodebuddyTurnUsage(sessionId, env, { since: 3_000 })).toBeUndefined()
    expect(
      await readCodebuddyTurnUsage(sessionId, env, {
        since: 1_000,
        signal: AbortSignal.abort()
      })
    ).toBeUndefined()
    expect(
      await readCodebuddyTurnUsage('00000000-0000-0000-0000-000000000000', env, { since: 1_000 })
    ).toBeUndefined()
  } finally {
    await rm(configDir, { recursive: true, force: true })
  }
})
