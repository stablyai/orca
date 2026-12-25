import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { NO_TRANSCRIPT_MESSAGES } from '../transcripts/session-transcript-consumers'
import { parseClaudeSessionFile } from './claude/session-scanner-primary-parsers'
import { parseCodexSessionFile } from './codex/session-scanner-codex-parser'
import {
  createSnapshottableCodexResumeState,
  restoreCodexSessionResumeState
} from './codex/session-scanner-codex-resume-restore'

const AT = '2026-12-20T10:00:00.000Z'
let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-background-run-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function transcript(records: object[]) {
  const path = join(root, 'session.jsonl')
  await writeFile(path, records.map((record) => `${JSON.stringify(record)}\n`).join(''))
  return { path, mtimeMs: 1, modifiedAt: AT }
}

const record = (type: string, payload: object) => ({ timestamp: AT, type, payload })
const meta = (source: string, threadSource = 'user') =>
  record('session_meta', { id: 'thread-1', cwd: '/repo', source, thread_source: threadSource })
const turn = (turnId: string) => record('turn_context', { turn_id: turnId, cwd: '/repo' })
const legacyUser = () => record('event_msg', { type: 'user_message', message: 'Review the diff' })
const paginatedUser = (turnId: string) =>
  record('event_msg', {
    type: 'item_completed',
    turn_id: turnId,
    item: { type: 'UserMessage', content: [{ type: 'text', text: 'Review the diff' }] }
  })

it('marks Codex exec and automation threads until a later turn carries them on', async () => {
  const isBackground = async (records: object[]): Promise<boolean> =>
    (await parseCodexSessionFile(await transcript(records), 'linux'))?.backgroundRun === true
  const run = [meta('exec'), turn('t1'), legacyUser()]

  expect(await isBackground(run)).toBe(true)
  // Steering inside the opening turn and tool activity in a later one are not a second request.
  expect(
    await isBackground([
      ...run,
      legacyUser(),
      turn('t2'),
      record('response_item', { type: 'function_call_output', output: 'ok' })
    ])
  ).toBe(true)
  expect(await isBackground([...run, turn('t2'), legacyUser()])).toBe(false)
  const paginated = record('session_meta', {
    id: 'thread-1',
    source: 'vscode',
    thread_source: 'automation',
    history_mode: 'paginated'
  })
  expect(await isBackground([paginated, turn('t1'), paginatedUser('t1')])).toBe(true)
  expect(
    await isBackground([paginated, turn('t1'), paginatedUser('t1'), paginatedUser('t2')])
  ).toBe(false)
  expect(await isBackground([meta('cli'), turn('t1'), legacyUser()])).toBe(false)
})

it('keeps the opening turn across a resume snapshot, so an appended turn still reveals', async () => {
  const file = await transcript([])
  const state = createSnapshottableCodexResumeState(file, null)
  for (const line of [meta('exec'), turn('t1'), legacyUser()]) {
    state.consumeLine(JSON.stringify(line))
  }
  const restored = restoreCodexSessionResumeState(
    file,
    null,
    NO_TRANSCRIPT_MESSAGES,
    JSON.parse(JSON.stringify(state.snapshot?.()))
  )
  expect((await restored?.finalize('linux'))?.backgroundRun).toBe(true)
  for (const line of [turn('t2'), legacyUser()]) {
    restored?.consumeLine(JSON.stringify(line))
  }
  expect((await restored?.finalize('linux'))?.backgroundRun).toBeUndefined()
})

it('marks Claude sessions only while every stated entrypoint is print mode', async () => {
  const isBackground = async (...entrypoints: (string | undefined)[]): Promise<boolean> => {
    const file = await transcript(
      entrypoints.map((entrypoint) => ({
        type: 'user',
        timestamp: AT,
        sessionId: 'session-1',
        ...(entrypoint ? { entrypoint } : {}),
        message: { role: 'user', content: 'Review the diff' }
      }))
    )
    return (await parseClaudeSessionFile(file, 'linux'))?.backgroundRun === true
  }

  expect(await isBackground('sdk-cli', 'sdk-cli')).toBe(true)
  expect(await isBackground('sdk-cli', 'cli')).toBe(false)
  expect(await isBackground('cli', 'sdk-cli')).toBe(false)
  // Orca chats, other SDKs and transcripts that state nothing stay listed.
  for (const entrypoint of ['orca', 'sdk-ts', 'claude-desktop', undefined]) {
    expect(await isBackground(entrypoint)).toBe(false)
  }
})
