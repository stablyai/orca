import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readClaudeUsage } from './claude-usage'

const SESSION = '0b5c6a2e-1111-4a2b-9c3d-000000000001'
const CWD = '/work/ticket-1'
let config: string

const reply = (id: string, model: string, usage: object, second = 0) =>
  JSON.stringify({
    type: 'assistant',
    requestId: `req_${id}`,
    timestamp: `2026-01-01T00:00:0${second}.000Z`,
    message: { id, model, content: [{ type: 'text', text: 'made-up reply' }], usage }
  })

function write(root: string, file: string, ...lines: string[]): string {
  const path = join(root, 'projects', '-work-ticket-1', file)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, lines.join('\n'))
  return path
}

beforeEach(() => {
  config = mkdtempSync(join(tmpdir(), 'claude-usage-'))
  vi.stubEnv('CLAUDE_CONFIG_DIR', config)
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(config, { recursive: true, force: true })
})

const cached = {
  input_tokens: 1000,
  cache_read_input_tokens: 100_000,
  cache_creation_input_tokens: 10_000,
  cache_creation: { ephemeral_5m_input_tokens: 6000, ephemeral_1h_input_tokens: 4000 }
}

it('counts each response once per model, across repeats and nested subagent files', async () => {
  const first = reply('msg_1', 'claude-opus-5-6', { ...cached, output_tokens: 1000 }, 1)
  write(
    config,
    `${SESSION}.jsonl`,
    JSON.stringify({ type: 'user', message: { role: 'user', content: 'made-up prompt' } }),
    reply('msg_1', 'claude-opus-5-6', { ...cached, output_tokens: 10 }),
    first,
    reply('msg_2', 'claude-sonnet-5-5', { input_tokens: 500, output_tokens: 200 }, 2),
    reply('msg_3', 'claude-nova-9', { input_tokens: 50, output_tokens: 60 }, 3)
  )
  write(
    config,
    `${SESSION}/subagents/workflows/w1/agent-1.jsonl`,
    first,
    reply('msg_4', 'claude-haiku-4-5-20251001', { input_tokens: 1000, output_tokens: 1000 }, 5)
  )
  // Newer and far bigger, but another session.
  write(
    config,
    'ffffffff-2222.jsonl',
    reply('msg_9', 'claude-opus-5-6', { input_tokens: 9e9, output_tokens: 9e9 }, 9)
  )

  expect(await readClaudeUsage(SESSION, CWD)).toEqual({
    startedAt: '2026-01-01T00:00:00.000Z',
    endedAt: '2026-01-01T00:00:05.000Z',
    models: [
      {
        model: 'claude-opus-5-6',
        tokens: { input: 1000, output: 1000, cacheRead: 100_000, cacheWrite: 10_000 },
        costUsd: 0.106,
        unknown: null
      },
      {
        model: 'claude-sonnet-5-5',
        tokens: { input: 500, output: 200, cacheRead: 0, cacheWrite: 0 },
        costUsd: 0.003,
        unknown: null
      },
      {
        model: 'claude-nova-9',
        tokens: { input: 50, output: 60, cacheRead: 0, cacheWrite: 0 },
        costUsd: null,
        unknown: 'no-price'
      },
      {
        model: 'claude-haiku-4-5-20251001',
        tokens: { input: 1000, output: 1000, cacheRead: 0, cacheWrite: 0 },
        costUsd: 0.006,
        unknown: null
      }
    ]
  })
})

it('prices a recorded Claude session as before, and skips its synthetic error line', async () => {
  const fixture = join(__dirname, '__fixtures__', 'claude-session.jsonl')
  const target = write(config, `${SESSION}.jsonl`)
  cpSync(fixture, target)
  const { models } = await readClaudeUsage(SESSION, CWD)
  // $0.021012 + $0.006508 on Opus, $0.001 in the sidechain.
  expect(models.map(({ model, costUsd }) => [model, costUsd])).toEqual([
    ['claude-opus-5-5', 0.02752],
    ['claude-haiku-4-5-20251001', 0.001]
  ])
})

it('reads the file the agent named in another profile folder, unless it is not this session', async () => {
  const profile = join(config, 'other-profile')
  const line = reply('msg_1', 'claude-sonnet-5-5', { input_tokens: 500, output_tokens: 200 })
  const own = write(profile, `${SESSION}.jsonl`, line)
  const foreign = write(profile, 'ffffffff-2222.jsonl', readFileSync(own, 'utf8'))

  expect((await readClaudeUsage(SESSION, CWD, own)).models[0]?.costUsd).toBe(0.003)
  expect((await readClaudeUsage(SESSION, CWD, foreign)).models).toEqual([
    { model: null, tokens: null, costUsd: null, unknown: 'no-transcript' }
  ])
})

it('says what it could not read instead of counting it as 0', async () => {
  const unknown = async (...lines: string[]) => {
    write(config, `${SESSION}.jsonl`, ...lines)
    return (await readClaudeUsage(SESSION, CWD)).models.map((part) => [part.costUsd, part.unknown])
  }
  const good = reply('msg_1', 'claude-sonnet-5-5', { input_tokens: 500, output_tokens: 200 })
  const usage = { input_tokens: 500, output_tokens: 200 }

  expect((await readClaudeUsage(SESSION, CWD)).models[0]?.unknown).toBe('no-transcript')
  expect(await unknown('{"type":"user"}')).toEqual([[null, 'no-usage']])
  expect(await unknown(good, good.replace('msg_1', 'msg_2').slice(0, -20))).toEqual([
    [0.003, null],
    [null, 'unreadable']
  ])
  expect(await unknown(reply('msg_1', 'claude-sonnet-5-5', { output_tokens: 200 }))).toEqual([
    [null, 'unreadable']
  ])
  // A model field that is not an id could carry text, so it is not stored.
  expect(await unknown(reply('msg_1', 'some prompt text', usage))).toEqual([[null, 'unreadable']])
  expect(await unknown(reply('m', 'claude-opus-5-5', { ...usage, speed: 'fast' }))).toEqual([
    [null, 'no-price']
  ])
})
