import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { liveResumeRecord } from '#shared/agent-session/lifecycle/resume/agent-resume-record-from-status'
import { resumeStatusFromHookRow } from '../../../../runtime/terminal/stop/hook-status-resume-records'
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

function relaunch(
  launchedAt = server.getStatusSnapshot()[0].receivedAt + 1,
  transcriptPath?: string
): void {
  server.recordLaunchResumeIdentity({
    paneKey: PANE,
    worktreeId: 'wt-1',
    agentType: 'codex',
    providerSession: { key: 'session_id', id: SESSION, transcriptPath },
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

function sharedRollout() {
  const tail = join('sessions', '2026', '12', '14', `rollout-2026-12-14T00-00-00-${SESSION}.jsonl`)
  const system = join(userDataPath, '.codex', tail)
  mkdirSync(dirname(system), { recursive: true })
  writeFileSync(system, '')
  const account = (id: string) => {
    const home = join(userDataPath, 'codex-accounts', id, 'home')
    mkdirSync(home, { recursive: true })
    symlinkSync(join(userDataPath, '.codex', 'sessions'), join(home, 'sessions'), 'junction')
    return join(home, tail)
  }
  return { system, a: account('a'), b: account('b') }
}

const savedPath = () => server.getStatusSnapshot()[0].providerSession?.transcriptPath

it('keeps the hook path when an ID-only launch arrives late', async () => {
  const { b } = sharedRollout()
  await hook('UserPromptSubmit', { prompt: 'hello', transcript_path: b })
  relaunch(1)
  expect(savedPath()).toBe(b)
})

it('keeps the launch account through system hooks and an Orca restart', async () => {
  const { system, b } = sharedRollout()
  relaunch(1, b)
  await hook('UserPromptSubmit', { prompt: 'hello', transcript_path: system })
  await hook('Stop', { transcript_path: system })
  await restart()
  expect(savedPath()).toBe(b)
  await hook('UserPromptSubmit', { prompt: 'again', transcript_path: system })
  expect(savedPath()).toBe(b)
})

describe.each(['b', 'system'] as const)('Restart to %s', (destination) => {
  it.each(['before launch publication', 'after launch publication', 'after a new turn'])(
    'keeps the new account when the old account reports Stop %s',
    async (order) => {
      const paths = sharedRollout()
      const { a, system } = paths
      relaunch(1, a)
      const stop = () => hook('Stop', { transcript_path: a })
      if (order === 'before launch publication') {
        await stop()
      }
      relaunch(2, paths[destination])
      if (order === 'after launch publication') {
        await stop()
      }
      await hook('UserPromptSubmit', { prompt: 'hello', transcript_path: system })
      if (order === 'after a new turn') {
        await stop()
      }
      await restart()
      expect(savedPath()).toBe(paths[destination])
      relaunch(undefined, system)
      expect(savedPath()).toBe(system)
    }
  )
})

it('honors a manual resume after exit', async () => {
  const { a, b, system } = sharedRollout()
  relaunch(1, b)
  await hook('UserPromptSubmit', { prompt: 'hello', transcript_path: a })
  expect(savedPath()).toBe(b)
  server.reconcileEndedProcessForPaneKeys([PANE], {
    preserveResumeIdentity: true,
    confirmedExit: 'proven'
  })
  await hook('UserPromptSubmit', { prompt: 'again', transcript_path: system })
  expect(savedPath()).toBe(system)
})

it('keeps children started before the first parent hook after a mid-turn restart', async () => {
  const { system, b } = sharedRollout()
  relaunch(1, b)
  await hook('UserPromptSubmit', { prompt: 'hello', transcript_path: system })
  await restart()
  const counts = []
  for (const agent_id of ['one', 'two', 'three', 'four']) {
    await hook('SubagentStart', { agent_id })
    await hook('PreToolUse', { tool_name: 'shell', transcript_path: system })
    counts.push(server.getStatusSnapshot()[0].subagents?.length ?? 0)
  }
  expect(counts).toEqual([1, 2, 3, 4])
})

it('reads the parent approval setting immediately when its old account link disappears', async () => {
  const { system, b } = sharedRollout()
  writeFileSync(system, '{"type":"turn_context","payload":{"approvals_reviewer":"auto_review"}}\n')
  await hook('UserPromptSubmit', { prompt: 'hello', transcript_path: b })
  rmSync(join(userDataPath, 'codex-accounts', 'b', 'home', 'sessions'))
  await hook('PreToolUse', { tool_name: 'shell', transcript_path: b })
  await hook('PermissionRequest', { tool_name: 'shell', transcript_path: system })
  expect(server.getStatusSnapshot()[0].state).toBe('working')
})

// Codex's recap runs as a second thread of the same process; bound to the pane, it strands the real conversation.
it.each([{ source: 'startup' }, undefined])(
  'keeps a recap thread out of a pane without a row (start: %o)',
  async (start) => {
    const thread = { session_id: OTHER_SESSION, transcript_path: null }
    if (start) {
      await hook('SessionStart', { ...thread, ...start })
    }
    await hook('UserPromptSubmit', {
      ...thread,
      prompt: 'Write a brief catch-up for a user returning to this task. Return JSON with summary.'
    })
    await hook('Stop', { ...thread, last_assistant_message: '{"summary":"Done"}' })
    expect(server.getStatusSnapshot()).toEqual([])

    const temporary = { transcript_path: null }
    await hook('SessionStart', { ...temporary, source: 'startup' })
    await hook('UserPromptSubmit', { ...temporary, prompt: 'Review changes' })
    expect(server.getStatusSnapshot()).toMatchObject([
      { state: 'working', prompt: 'Review changes', providerSession: { id: SESSION } }
    ])
  }
)

it('keeps the resumed session when a recap ends after a restart', async () => {
  relaunch(1)
  reportIdle()
  await restart()
  await hook('Stop', { session_id: OTHER_SESSION, transcript_path: null })
  expect(server.getStatusSnapshot()[0]?.providerSession?.id).toBe(SESSION)
})

it('keeps exact stateStartedAt when a launch restores a retired row from its resume record', async () => {
  let clock = 1_760_000_000_000
  const spy = vi.spyOn(Date, 'now').mockImplementation(() => ++clock)
  try {
    await hook('UserPromptSubmit', { prompt: 'work' })
    await hook('Stop', { last_assistant_message: 'done' })
    const [before] = server.getStatusSnapshot()
    expect(before.mainAgent?.stateStartedAt).toBeLessThan(before.stateStartedAt)
    const entry = resumeStatusFromHookRow(before, undefined)!
    const saved = liveResumeRecord({
      entry,
      retainsResumableIdentity: true,
      worktreeIdOf: () => 'wt-1',
      tabOf: () => ({ id: 'tab-1' }),
      capturedAt: before.receivedAt
    })!
    server.setTerminalPaneLifecycle({
      readSavedRecord: (paneKey) => (paneKey === PANE ? saved : undefined),
      ownsProcess: () => true,
      isStopping: () => false,
      isReversibleStop: () => false,
      isPlaced: () => true
    })
    server.retireProcessAuthority(PANE, { confirmedExit: true })
    server.clearPaneState(PANE, { forgetAgentExit: true })
    relaunch(before.receivedAt + 5)
    const [restored] = server.getStatusSnapshotForPane(PANE)
    expect(restored.stateStartedAt).toBe(before.stateStartedAt)
  } finally {
    spy.mockRestore()
  }
})
