import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../../agent-hook-server'
import { buildBody, PANE, postHookEvent } from '../server.test-fixtures'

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

it('reports a Codex turn its lost process cut short, across a second restart', async () => {
  await hook('UserPromptSubmit', { prompt: 'Review changes' })
  for (let resumes = 0; resumes < 2; resumes += 1) {
    await restart()
    // The startup sweep retires an open turn whose terminal is gone; a settled row is not swept.
    if (server.listUnconfirmedRestoredStatuses().length > 0) {
      server.reconcileEndedProcessForPaneKeys([PANE], { preserveResumeIdentity: true })
    }
    await hook('SessionStart', { source: 'resume' })
    expect(server.getStatusSnapshot()).toMatchObject([
      {
        state: 'done',
        prompt: 'Review changes',
        sessionBoundary: true,
        mainAgent: { state: 'done', outcome: 'interruption' }
      }
    ])
  }
  await hook('UserPromptSubmit', { prompt: 'Continue' })
  const [continued] = server.getStatusSnapshot()
  expect(continued).toMatchObject({ state: 'working', prompt: 'Continue' })
  expect(continued.mainAgent?.outcome).toBeUndefined()
})
