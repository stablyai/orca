import { runProcess } from '@orca/process-host'
import { getManagedScript } from '../../../../codex/hooks/definitions/codex-hook-script'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../../agent-hook-server'
import {
  buildBody,
  GOOD_PANE,
  ingestProgramStatusOsc,
  PANE,
  postHookEvent
} from '../server.test-fixtures'

vi.mock('../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

const SESSION = '11111111-1111-4111-8111-111111111112'
const OTHER_SESSION = '11111111-1111-4111-8111-111111111113'

let userDataPath = ''
let server = new AgentHookServer()

async function hook(name: string, fields: Record<string, unknown> = {}): Promise<void> {
  const payload = { hook_event_name: name, session_id: SESSION, ...fields }
  await postHookEvent(server, buildBody(payload), '/hook/codex')
}

async function restart(): Promise<void> {
  server.flushStatusPersistSync()
  server.stop()
  server = new AgentHookServer()
  await server.start({ userDataPath, env: 'production' })
}

/** Codex reports idle once its composer is ready, before any hook. */
function reportIdle(): void {
  ingestProgramStatusOsc(server, '\x1b]7501;state=idle:app=codex\x1b\\')
}

function relaunch(launchedAt = server.getStatusSnapshot()[0].receivedAt + 1): void {
  server.recordLaunchResumeIdentity({
    paneKey: PANE,
    worktreeId: 'wt-1',
    agentType: 'codex',
    providerSession: { key: 'session_id', id: SESSION },
    launchedAt
  })
}

beforeEach(async () => {
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-live-codex-resume-'))
  server = new AgentHookServer()
  await server.start({ userDataPath, env: 'production' })
})

afterEach(() => {
  server.stop()
  rmSync(userDataPath, { recursive: true, force: true })
})

it('keeps a completed Codex turn until a new prompt or a new session', async () => {
  await hook('UserPromptSubmit', { prompt: 'Review changes' })
  await hook('Stop', { last_assistant_message: 'Reviewed' })
  const [completed] = server.getStatusSnapshot()
  await restart()

  relaunch()
  reportIdle()
  await hook('SessionStart', { source: 'resume' })
  const [resumed] = server.getStatusSnapshot()
  expect(resumed).toMatchObject({
    state: 'done',
    prompt: 'Review changes',
    lastAssistantMessage: 'Reviewed',
    stateStartedAt: completed.stateStartedAt
  })
  expect(resumed.sessionBoundary).not.toBe(true)

  await hook('UserPromptSubmit', { prompt: 'Fix it' })
  expect(server.getStatusSnapshot()).toMatchObject([{ state: 'working', prompt: 'Fix it' }])
  await hook('Stop', { last_assistant_message: 'Fixed' })

  await hook('SessionStart', { source: 'clear', session_id: OTHER_SESSION })
  expect(server.getStatusSnapshot()).toMatchObject([
    { state: 'done', prompt: '', sessionBoundary: true, providerSession: { id: OTHER_SESSION } }
  ])
})

it.skipIf(process.platform === 'win32').each(['live', 'spool'])(
  'keeps the linked account path from a %s Codex hook and ignores a private copy',
  async (mode) => {
    const home = join(userDataPath, 'Zoë B')
    const tail = join(
      'sessions',
      '2026',
      '12',
      '14',
      `rollout-2026-12-14T00-00-00-${SESSION}.jsonl`
    )
    const path = join(userDataPath, '.codex', tail)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, '')
    mkdirSync(home)
    symlinkSync(join(userDataPath, '.codex', 'sessions'), join(home, 'sessions'), 'dir')
    const script = join(userDataPath, 'hook.sh')
    writeFileSync(script, getManagedScript())
    const env = server.buildPtyEnv()
    if (mode === 'spool') {
      server.stop()
    }
    const send = async (codexHome: string, paneKey: string) => {
      const result = await runProcess({
        program: '/bin/sh',
        args: [script],
        env: {
          ...env,
          PATH: '/usr/bin:/bin',
          HOME: userDataPath,
          CODEX_HOME: codexHome,
          ORCA_PANE_KEY: paneKey
        },
        input: JSON.stringify({
          hook_event_name: 'UserPromptSubmit',
          prompt: 'hello',
          session_id: SESSION,
          transcript_path: path
        }),
        timeoutMs: 5000
      })
      expect(result.code).toBe(0)
    }
    const other = join(userDataPath, 'private')
    mkdirSync(dirname(join(other, tail)), { recursive: true })
    writeFileSync(join(other, tail), 'different')
    await send(other, GOOD_PANE)
    await send(home, PANE)
    if (mode === 'spool') {
      server = new AgentHookServer()
      await server.start({ userDataPath, env: 'production' })
    }
    const saved = (pane: string) =>
      server.getStatusSnapshot().find((row) => row.paneKey === pane)?.providerSession
        ?.transcriptPath
    expect(saved(GOOD_PANE)).toBe(path)
    expect(saved(PANE)).toBe(join(home, tail))
  }
)

it('takes a new launch path before the first turn of the same conversation', async () => {
  await hook('UserPromptSubmit', { prompt: 'hello', transcript_path: '/old.jsonl' })
  await restart()
  server.recordLaunchResumeIdentity({
    paneKey: PANE,
    worktreeId: 'wt-1',
    agentType: 'codex',
    providerSession: { key: 'session_id', id: SESSION, transcriptPath: '/new.jsonl' },
    launchedAt: server.getStatusSnapshot()[0].receivedAt + 1
  })
  expect(server.getStatusSnapshot()[0].providerSession?.transcriptPath).toBe('/new.jsonl')
})
