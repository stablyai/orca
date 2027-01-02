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
const row = (at: number, fields: object) =>
  `${JSON.stringify({ timestamp: new Date(at).toISOString(), ...fields })}\n`
const answer = (at: number, stopReason = 'stop') =>
  row(at, { type: 'message', message: { role: 'assistant', stopReason } })
const WOKEN = row(HOUR_AGO + 9, { type: 'custom_message', customType: 'irc:incoming' })
const EXIT = row(HOUR_AGO, { type: 'custom', customType: 'session_exit', data: { kind: 'normal' } })
const toolResult = (details: object) =>
  row(HOUR_AGO - 99, { type: 'message', message: { role: 'toolResult', details } })
const LEFT_SHELL_JOB = toolResult({ backgroundJobs: [{ id: 'node-job', label: 'node job.mjs' }] })
const ASYNC_BASH = toolResult({ async: { state: 'running', jobId: 'build-1', type: 'bash' } })
const ASYNC_TASK = toolResult({ async: { state: 'running', jobId: 'Grand', type: 'task' } })
const PAST_TAIL = row(HOUR_AGO - 50, { type: 'message', text: 'x'.repeat(300 * 1024) })
const ENDED = { '.jsonl': answer(HOUR_AGO - 9), '/Kid.jsonl': EXIT, '/Kid/Grand.jsonl': EXIT }
const dirs: string[] = []

afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, maxRetries: 3 })))
})

async function ended(
  files: Record<string, string>,
  { turnEndedAt = HOUR_AGO, justWritten = '' } = {}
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
  return ompSubagentsEnded(ID, turnEndedAt)
}

it('counts a chat’s agents as ended only when every transcript shows it', async () => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date', 'performance', 'setTimeout'] })
  const chat = ENDED['.jsonl']
  expect(await ended({ '/changes.jsonl': '{}' })).toBe(true)
  // A subagent is at work, was just woken, or is still shutting down.
  expect(await ended({ '/Kid.jsonl': EXIT + WOKEN })).toBe(false)
  expect(await ended({ '/Kid/Grand.jsonl': answer(HOUR_AGO) })).toBe(false)
  expect(await ended({ '/Kid.jsonl': EXIT.replace('normal', 'fatal') })).toBe(false)
  expect(await ended({}, { justWritten: '/Kid.jsonl' })).toBe(false)
  expect(await ended({}, { turnEndedAt: NOW })).toBe(false)
  expect(await ended({ '/a.txt': 'a', '/Kid.jsonl': '', '/Kid/Grand.jsonl': '' })).toBe(false)
  // One of them woke the chat's own agent, which went on after the turn Orca saw.
  expect(await ended({ '.jsonl': chat + WOKEN })).toBe(false)
  expect(await ended({ '.jsonl': chat + answer(HOUR_AGO + 9) })).toBe(false)
  expect(await ended({ '.jsonl': answer(HOUR_AGO - 9, 'aborted') })).toBe(false)
  // A shell job outlives the agent that started it.
  expect(await ended({ '/Kid.jsonl': LEFT_SHELL_JOB + PAST_TAIL + EXIT })).toBe(false)
  expect(await ended({ '/Kid.jsonl': ASYNC_BASH + PAST_TAIL + EXIT })).toBe(false)
  expect(await ended({ '.jsonl': LEFT_SHELL_JOB + PAST_TAIL + chat })).toBe(false)
  // Orca follows the chat's own background commands itself.
  expect(await ended({ '.jsonl': ASYNC_BASH + chat })).toBe(true)
  expect(await ended({ '/Kid.jsonl': ASYNC_TASK + row(0, { text: LEFT_SHELL_JOB }) + EXIT })).toBe(
    true
  )
  await expect(ended({ '/Kid.jsonl': `${EXIT}{"type":"mess` })).rejects.toThrow(SyntaxError)
})
