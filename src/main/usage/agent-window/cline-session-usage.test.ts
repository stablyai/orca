import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { collectAgentWindowUsage } from './agent-window-usage'
import { promptCacheTokens } from '../../../shared/agent-usage/prompt-cache/prompt-cache-stats'

const WORKTREE = '/home/user/repo'
const START = Date.parse('2026-06-01T10:00:00Z')
let dir: string

function session(
  id: string,
  cwd: string,
  responses: { at: number; input: number; read: number; write: number; output: number }[]
) {
  mkdirSync(join(dir, id), { recursive: true })
  writeFileSync(join(dir, id, `${id}.json`), JSON.stringify({ session_id: id, cwd }))
  writeFileSync(
    join(dir, id, `${id}.messages.json`),
    JSON.stringify({
      messages: [
        { role: 'user', content: [], ts: START },
        ...responses.map(({ at, input, read, write, output }) => ({
          role: 'assistant',
          ts: at,
          modelInfo: { id: 'provider-a/model-b' },
          metrics: {
            inputTokens: input,
            cacheReadTokens: read,
            cacheWriteTokens: write,
            outputTokens: output
          }
        }))
      ]
    })
  )
}

const collect = () =>
  collectAgentWindowUsage(
    'cline',
    {
      worktreeId: `repo-1::${WORKTREE}`,
      terminalSessionId: null,
      startedAt: START,
      completedAt: START + 60_000,
      chatSessionId: null
    },
    { claudeUsage: null, codexUsage: null }
  )

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cline-sessions-'))
  process.env.CLINE_SESSION_DATA_DIR = dir
})
afterEach(() => {
  delete process.env.CLINE_SESSION_DATA_DIR
  rmSync(dir, { recursive: true, force: true })
})

describe('Cline window usage', () => {
  it("sums a terminal run's responses from the one session in its worktree, input counted once", async () => {
    // Cline's input is the whole prompt, cache reads included.
    session(`${START}_aaaaa`, WORKTREE, [
      { at: START + 1_000, input: 7_000, read: 0, write: 0, output: 3 },
      { at: START + 5_000, input: 7_100, read: 6_600, write: 0, output: 100 },
      // After the window and its tail.
      { at: START + 10 * 60_000, input: 9_000, read: 8_000, write: 0, output: 1 }
    ])
    session(`${START}_bbbbb`, '/home/user/other', [
      { at: START + 2_000, input: 1, read: 0, write: 0, output: 1 }
    ])
    const usage = await collect()
    expect(usage).toMatchObject({
      status: 'known',
      provider: 'cline',
      inputTokens: 7_500,
      cacheReadTokens: 6_600,
      cacheWriteTokens: 0,
      outputTokens: 103
    })
    expect(promptCacheTokens(usage)).toEqual({
      promptTokens: 14_100,
      cacheReadTokens: 6_600,
      cacheWriteTokens: 0
    })
  })

  it('leaves a run unknown when two Cline sessions ran in its worktree at once', async () => {
    session(`${START}_aaaaa`, WORKTREE, [
      { at: START + 1_000, input: 7_000, read: 0, write: 0, output: 3 }
    ])
    session(`${START + 500}_ccccc`, WORKTREE, [
      { at: START + 2_000, input: 5_000, read: 0, write: 0, output: 3 }
    ])
    expect(await collect()).toMatchObject({
      status: 'unavailable',
      unavailableReason: 'ambiguous_session'
    })
  })

  it('keeps a run measurable when another session in its worktree had no responses in the window', async () => {
    session(`${START}_aaaaa`, WORKTREE, [
      { at: START + 1_000, input: 7_000, read: 0, write: 0, output: 3 }
    ])
    // Written during the window (resumed later), but its responses are all before the run.
    session(`${START - 3_600_000}_ddddd`, WORKTREE, [
      { at: START - 3_000_000, input: 5_000, read: 0, write: 0, output: 3 }
    ])
    expect(await collect()).toMatchObject({ status: 'known', inputTokens: 7_000 })
  })

  it('reads sessions from the CLINE_DIR Cline runs with', async () => {
    delete process.env.CLINE_SESSION_DATA_DIR
    const root = dir
    dir = join(root, 'data', 'sessions')
    process.env.CLINE_DIR = root
    try {
      session(`${START}_eeeee`, WORKTREE, [
        { at: START + 1_000, input: 4_000, read: 1_000, write: 0, output: 9 }
      ])
      expect(await collect()).toMatchObject({ status: 'known', cacheReadTokens: 1_000 })
    } finally {
      delete process.env.CLINE_DIR
      dir = root
    }
  })

  it('keeps a run unknown when another session in its worktree has a malformed file, and names the one it read', async () => {
    session(`${START}_aaaaa`, WORKTREE, [
      { at: START + 1_000, input: 7_000, read: 0, write: 0, output: 3 }
    ])
    const broken = `${START + 100}_fffff`
    session(broken, WORKTREE, [])
    writeFileSync(join(dir, broken, `${broken}.messages.json`), '{')
    expect(await collect()).toMatchObject({
      status: 'unavailable',
      unavailableReason: 'ambiguous_session'
    })
    // A valid file with no responses in the window leaves the other session as the match, and the
    // usage names that session.
    writeFileSync(join(dir, broken, `${broken}.messages.json`), JSON.stringify({ messages: [] }))
    expect(await collect()).toMatchObject({ status: 'known', providerSessionId: `${START}_aaaaa` })
  })
})
