import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createContextReader } from './session-transcript'

let home: string
const usage = (tokens: number) =>
  `${JSON.stringify({ type: 'assistant', message: { usage: { input_tokens: tokens } } })}\n`
const agent = (value: string) => ({
  paneId: 'w1:p1',
  seatId: 'w1',
  name: null,
  kind: 'claude',
  cwd: null,
  status: 'idle' as const,
  alive: true,
  session: { kind: 'id' as const, value }
})

beforeAll(async () => {
  home = await mkdtemp(path.join(tmpdir(), 'quibo-context-'))
  const project = path.join(home, '.claude', 'projects', 'demo')
  await mkdir(project, { recursive: true })
  // A tool result larger than the first tail read sits after the usage.
  const bulky = `${JSON.stringify({ type: 'user', content: 'x'.repeat(600_000) })}\n`
  await writeFile(path.join(project, 'abc-1.jsonl'), usage(1234) + bulky)
  await writeFile(path.join(home, '.claude', 'secret.jsonl'), usage(9))
})

afterAll(() => rm(home, { recursive: true, force: true }))

describe('context reader', () => {
  it('finds a session by id and never lets an id leave the session folder', async () => {
    const read = createContextReader({ env: {}, home })
    expect(await read(agent('abc-1'))).toMatchObject({ state: 'known', tokens: 1234 })
    expect(await read(agent('../../secret'))).toEqual({
      state: 'unknown',
      reason: 'no-transcript'
    })
  })
})
