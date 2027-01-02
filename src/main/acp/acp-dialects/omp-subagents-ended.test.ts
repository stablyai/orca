// @orca-isolated-worker: its fake timers would stay in the process-wide awake clock.
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { ompSubagentsEnded } from './omp-subagents-ended'

// A wrong `true` closes the chat and loses the work its agents are still doing.
const ID = '01a2d363-5ada-72b1-a989-050a6c3200f0'
const NOW = Date.UTC(2027, 0, 1)
const HOUR_AGO = NOW - 3_600_000
const TURN = { sentAt: HOUR_AGO - 10_000, endedAt: HOUR_AGO }
const row = (at: number, fields: object) =>
  `${JSON.stringify({ timestamp: new Date(at).toISOString(), ...fields })}\n`
const answer = (at: number, stopReason = 'stop') =>
  row(at, { type: 'message', message: { role: 'assistant', stopReason } })
const received = (customType: string) => row(HOUR_AGO + 9, { type: 'custom_message', customType })
const EXIT = row(HOUR_AGO, { type: 'custom', customType: 'session_exit', data: { kind: 'normal' } })
const ENDED = { '.jsonl': answer(HOUR_AGO - 9), '/Kid.jsonl': EXIT, '/Kid/Grand.jsonl': EXIT }
const dirs: string[] = []

afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, maxRetries: 3 })))
})

async function ended(
  files: Record<string, string>,
  { turn = TURN, justWritten = '' } = {}
): Promise<boolean> {
  const dir = await mkdtemp(join(tmpdir(), 'omp-subagents-'))
  dirs.push(dir)
  vi.stubEnv('OMP_CODING_AGENT_DIR', dir)
  for (const [name, text] of Object.entries({ ...ENDED, ...files }).filter(([, text]) => text)) {
    const file = join(dir, 'project', `2027-01-01T22-33-53-626Z_${ID}${name}`)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, text)
    await utimes(file, NOW / 1000, (name === justWritten ? NOW : HOUR_AGO) / 1000)
  }
  return ompSubagentsEnded(ID, turn)
}

it('counts a chat’s agents as ended only when every transcript shows it', async () => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date', 'performance', 'setTimeout'] })
  const chat = ENDED['.jsonl']
  const evalState = {
    type: 'message',
    message: { role: 'custom', customType: 'eval-state-context' }
  }
  const notes = `${received('async-result')}${received('eval-state-context')}${row(HOUR_AGO + 9, evalState)}`
  expect(await ended({ '/changes.jsonl': '{}', '/local/a.jsonl': '{}' })).toBe(true)
  expect(await ended({ '.jsonl': chat + notes })).toBe(true)
  // A subagent is at work, was just woken, or is still shutting down.
  expect(await ended({ '/Kid.jsonl': EXIT + received('irc:incoming') })).toBe(false)
  expect(await ended({ '/a.txt': 'a', '/Kid.jsonl': '', '/Kid/Grand.jsonl': '' })).toBe(false)
  expect(await ended({ '/Kid/Grand.jsonl': answer(HOUR_AGO) })).toBe(false)
  expect(await ended({ '/Kid.jsonl': EXIT.replace('normal', 'fatal') })).toBe(false)
  expect(await ended({}, { justWritten: '/Kid.jsonl' })).toBe(false)
  expect(await ended({}, { turn: { ...TURN, endedAt: NOW } })).toBe(false)
  // One of them woke the chat's own agent, which went on after the turn Orca saw.
  expect(await ended({ '.jsonl': chat + received('irc:incoming') + notes })).toBe(false)
  expect(await ended({ '.jsonl': chat + answer(HOUR_AGO + 9) })).toBe(false)
  expect(await ended({ '.jsonl': answer(HOUR_AGO - 9, 'aborted') })).toBe(false)
  // Orca's last turn was a command, or went to another transcript.
  expect(await ended({ '.jsonl': answer(TURN.sentAt - 9) })).toBe(false)
  await expect(ended({ '/Kid.jsonl': `${EXIT}{"type":"mess` })).rejects.toThrow(SyntaxError)
  // A subagent woken just before the computer slept has had no time to write.
  vi.setSystemTime(NOW + 3_600_000)
  expect(await ended({})).toBe(false)
  vi.advanceTimersByTime(4 * 60_000)
  expect(await ended({})).toBe(false)
  vi.advanceTimersByTime(60_000)
  expect(await ended({})).toBe(true)
})
