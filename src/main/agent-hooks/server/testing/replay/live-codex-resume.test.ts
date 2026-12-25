import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../../agent-hook-server'
import { buildBody, ingestProgramStatusOsc, PANE, postHookEvent } from '../server.test-fixtures'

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

it.each([true, false])(
  'reports a Codex turn its lost process cut short, across a second restart (swept: %s)',
  async (swept) => {
    await hook('UserPromptSubmit', { prompt: 'Review changes' })
    const cut = {
      state: 'done',
      prompt: 'Review changes',
      sessionBoundary: true,
      mainAgent: { state: 'done', outcome: 'interruption' }
    }
    for (let resumes = 0; resumes < 2; resumes += 1) {
      await restart()
      if (swept && server.listUnconfirmedRestoredStatuses().length > 0) {
        server.reconcileEndedProcessForPaneKeys([PANE], { preserveResumeIdentity: true })
      }
      relaunch()
      reportIdle()
      expect(server.getStatusSnapshot()).toMatchObject([cut])
    }
    await hook('SessionStart', { source: 'resume' })
    expect(server.getStatusSnapshot()).toMatchObject([cut])

    await hook('UserPromptSubmit', { prompt: 'Continue' })
    const [continued] = server.getStatusSnapshot()
    expect(continued).toMatchObject({ state: 'working', prompt: 'Continue' })
    expect(continued.mainAgent?.outcome).toBeUndefined()
  }
)

it('keeps a dismissed cut turn dismissed across another restart', async () => {
  await hook('UserPromptSubmit', { prompt: 'Review changes' })
  await restart()
  relaunch()
  reportIdle()
  server.dropStatusEntry(PANE)

  await restart()
  relaunch()
  reportIdle()
  const [idle] = server.getStatusSnapshot()
  expect(idle).toMatchObject({ state: 'done', prompt: '' })
  expect(idle.mainAgent?.outcome).toBeUndefined()
})

it.each([true, false])(
  'does not call a turn cut short when its Codex process may have survived (create retried: %s)',
  async (retried) => {
    await hook('UserPromptSubmit', { prompt: 'Review changes' })
    await restart()
    if (retried) {
      // A retried create can join the running process, so it seeds from time zero.
      relaunch(0)
    }
    reportIdle()
    const [idle] = server.getStatusSnapshot()
    expect(idle).toMatchObject({ state: 'done', sessionBoundary: true })
    expect(idle.mainAgent?.outcome).toBeUndefined()
  }
)
