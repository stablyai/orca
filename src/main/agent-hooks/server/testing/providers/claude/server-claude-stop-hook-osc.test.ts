import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { AgentHookServer } from '../../../agent-hook-server'
import { readSavedStatus } from '../../persistence/last-status.test-fixtures'
import { buildBody, ingestProgramStatusOsc, PANE, postHookEvent } from '../../server.test-fixtures'

vi.mock('../../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

const REPLY = 'All tests pass.'
let server: AgentHookServer
let userDataPath: string
let published: string[]
const row = () => server.getStatusSnapshotForPane(PANE)[0]!
const osc = (state: string): void =>
  void ingestProgramStatusOsc(server, `\x1b]7501;state=${state}:app=claude-code\x07`)
const hook = async (
  hookEventName: string,
  payload: Record<string, unknown> = {}
): Promise<void> => {
  const response = await postHookEvent(server, buildBody(payload, { hookEventName }))
  expect(response.status).toBe(204)
}
const stop = (payload: Record<string, unknown> = {}) =>
  hook('Stop', { last_assistant_message: REPLY, background_tasks: [], ...payload })

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-claude-stop-hook-'))
  server = new AgentHookServer()
  await server.start({ env: 'production', userDataPath })
  await hook('UserPromptSubmit', { prompt: 'lead work' })
  published = []
  server.subscribeEnrichedStatus(({ payload }) => {
    if (payload.state !== published.at(-1)?.split(':')[0]) {
      published.push(`${payload.state}:${payload.lastAssistantMessage ?? ''}`)
    }
  })
})

afterEach(() => {
  server.stop()
  vi.useRealTimers()
  rmSync(userDataPath, { recursive: true, force: true })
})

it.each(['done', 'idle', 'error'])(
  'ends the turn with its reply once the program reports %s after its Stop hooks',
  async (state) => {
    osc('working')
    await stop()
    expect(row()).toMatchObject({ state: 'working', prompt: 'lead work' })
    osc(state)
    expect(row()).toMatchObject({
      state: 'done',
      prompt: 'lead work',
      lastAssistantMessage: REPLY,
      mainAgent: { state: 'done' }
    })
    expect(published).toEqual([`done:${REPLY}`])
  }
)

it('ends the turn on Stop when the program is no longer working or reports nothing', async () => {
  await stop()
  expect(row()).toMatchObject({ state: 'done', lastAssistantMessage: REPLY })
  await hook('UserPromptSubmit', { prompt: 'again' })
  osc('working')
  osc('done')
  await stop()
  expect(row()).toMatchObject({ state: 'done', prompt: 'again', lastAssistantMessage: REPLY })
})

it('ends the held turn when the program ends or never reports again', async () => {
  osc('working')
  await stop()
  server.ingestProgramStatusFacet({ paneKey: PANE, facet: null })
  expect(row()).toMatchObject({ state: 'done', lastAssistantMessage: REPLY })

  await hook('UserPromptSubmit', { prompt: 'again' })
  osc('working')
  await stop()
  vi.advanceTimersByTime(29 * 60_000)
  expect(row().state).toBe('working')
  vi.advanceTimersByTime(60_000)
  expect(row()).toMatchObject({ state: 'done', prompt: 'again', lastAssistantMessage: REPLY })
})

it('completes the held turn before a second prompt starts the next one', async () => {
  osc('working')
  await stop()
  await hook('UserPromptSubmit', { prompt: 'next' })
  expect(published).toEqual([`done:${REPLY}`, 'working:'])
  expect(row()).toMatchObject({ state: 'working', prompt: 'next' })
  vi.advanceTimersByTime(60 * 60_000)
  expect(row().state).toBe('working')
})

it.each(['PreToolUse', 'Stop'])(
  'completes the held turn when the next turn reports %s before its prompt',
  async (firstHook) => {
    const first = { prompt_id: '11111111-1111-4111-8111-111111111111' }
    const second = { prompt_id: '22222222-2222-4222-8222-222222222222' }
    await hook('UserPromptSubmit', { prompt: 'first', ...first })
    osc('working')
    await stop(first)
    published = []
    await hook(firstHook, { tool_name: 'Read', last_assistant_message: 'Next reply.', ...second })
    expect(published[0]).toBe(`done:${REPLY}`)
    await hook('UserPromptSubmit', { prompt: 'next', ...second })
    await stop({ last_assistant_message: 'Next reply.', ...second })
    osc('done')
    expect(row()).toMatchObject({ state: 'done', lastAssistantMessage: 'Next reply.' })
  }
)

it('drops the held Stop when a Stop hook sends Claude back to work', async () => {
  osc('working')
  await stop()
  // An agent-type Stop hook runs its own tools without continuing the turn.
  await hook('PreToolUse', { tool_name: 'Read', agent_id: 'hook-agent-1' })
  expect(row().state).toBe('working')
  await hook('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'pnpm test' } })
  await stop({ last_assistant_message: 'Fixed.', stop_hook_active: true })
  expect(published.some((entry) => entry.startsWith('done'))).toBe(false)
  osc('done')
  expect(row()).toMatchObject({ state: 'done', lastAssistantMessage: 'Fixed.' })
})

it.each(['subagent', 'shell'])(
  'keeps the pane working while a background %s runs',
  async (type) => {
    osc('working')
    await stop({ background_tasks: [{ id: 'task-1', type, status: 'running' }] })
    const held = { state: 'working', mainAgent: { state: 'done' }, lastAssistantMessage: REPLY }
    expect(row()).toMatchObject(held)
    osc('done')
    expect(row()).toMatchObject(held)
  }
)

it('reports an interrupted turn as cancelled, and an interrupted Stop hook as a finished turn', async () => {
  osc('working')
  await stop({ is_interrupt: true })
  expect(row()).toMatchObject({ state: 'done', interrupted: true })

  await hook('UserPromptSubmit', { prompt: 'again' })
  osc('working')
  await stop()
  const { receivedAt, stateStartedAt, prompt } = row()
  server.inferInterrupt({
    paneKey: PANE,
    intent: 'ctrl-c',
    baselineUpdatedAt: receivedAt,
    baselineStateStartedAt: stateStartedAt,
    baselinePrompt: prompt,
    baselineAgentType: 'claude'
  })
  expect(row()).toMatchObject({ state: 'done', lastAssistantMessage: REPLY })
  expect(row().interrupted).toBeUndefined()
})

it('follows a held Stop to the key its pane moved to', async () => {
  const moved = makePaneKey('tab-2', '33333333-3333-4333-8333-333333333333')
  osc('working')
  await stop()
  server.transferPaneAuthority(PANE, moved, 'pty-1')
  server.ingestProgramStatusFacet({ paneKey: moved, facet: null })
  expect(server.getStatusSnapshotForPane(moved)[0]).toMatchObject({
    state: 'done',
    tabId: 'tab-2',
    lastAssistantMessage: REPLY
  })
})

it('saves the held turn with its reply when Orca quits', async () => {
  osc('working')
  await stop()
  const statusPath = server.lastStatusPath!
  server.stop()
  expect(JSON.parse(readSavedStatus(statusPath)).entries[PANE].payload).toMatchObject({
    state: 'done',
    lastAssistantMessage: REPLY
  })
})

it('holds a Stop relayed from a remote host the same way', () => {
  const relay = (hookEventName: string, state: 'working' | 'done', lastAssistantMessage?: string) =>
    server.ingestRemote(
      {
        paneKey: PANE,
        tabId: 'tab-1',
        worktreeId: 'wt-1',
        source: 'claude',
        hookEventName,
        payload: {
          state,
          prompt: 'remote work',
          agentType: 'claude',
          lastAssistantMessage,
          mainAgent: { state, stateStartedAt: Date.now() }
        }
      },
      'ssh-1'
    )
  relay('UserPromptSubmit', 'working')
  osc('working')
  relay('Stop', 'done', REPLY)
  expect(row()).toMatchObject({ state: 'working', connectionId: 'ssh-1' })
  osc('done')
  expect(row()).toMatchObject({
    state: 'done',
    connectionId: 'ssh-1',
    lastAssistantMessage: REPLY
  })
})

const holdSessionTurn = async (session = { session_id: 'session-1' }) => {
  await hook('UserPromptSubmit', { prompt: 'lead work', ...session })
  osc('working')
  await stop(session)
  published = []
}

it('keeps a dismissed Claude turn from reappearing across timeout, OSC, prompt, and quit', async () => {
  const session = { session_id: 'session-1' }
  await holdSessionTurn(session)
  server.dropStatusEntry(PANE)
  vi.advanceTimersByTime(30 * 60_000)
  server.ingestProgramStatusFacet({ paneKey: PANE, facet: null })
  expect(published).toEqual([])
  expect(server.getPublicStatusSnapshotForPane(PANE)).toEqual([])
  expect(row()).toMatchObject({ providerSessionOnly: true })

  await holdSessionTurn(session)
  server.dropStatusEntry(PANE)
  osc('blocked:kind=permission')
  server.ingestProgramStatusFacet({ paneKey: PANE, facet: null })
  expect(row().state).toBe('waiting')
  expect(row().lastAssistantMessage).toBeUndefined()

  await holdSessionTurn(session)
  server.dropStatusEntry(PANE)
  await hook('UserPromptSubmit', { prompt: 'next', ...session })
  expect(published).toEqual(['working:'])
  expect(row()).toMatchObject({ state: 'working', prompt: 'next' })

  await holdSessionTurn(session)
  server.dropStatusEntry(PANE)
  const statusPath = server.lastStatusPath!
  server.stop()
  expect(JSON.parse(readSavedStatus(statusPath)).entries[PANE]).toMatchObject({
    providerSessionOnly: true
  })
})

it('forgets a held Stop on launch resume replacement and lands a post-dismiss Stop', async () => {
  const session = { session_id: 'session-1' }
  await holdSessionTurn(session)
  vi.advanceTimersByTime(10)
  server.recordLaunchResumeIdentity({
    paneKey: PANE,
    worktreeId: 'wt-1',
    agentType: 'claude',
    providerSession: { key: 'session_id', id: 'session-2' },
    launchedAt: Date.now()
  })
  osc('blocked:kind=permission')
  server.ingestProgramStatusFacet({ paneKey: PANE, facet: null })
  expect(row()).toMatchObject({ state: 'waiting', providerSession: { id: 'session-2' } })
  expect(row().lastAssistantMessage).toBeUndefined()

  await hook('UserPromptSubmit', { prompt: 'post-dismiss', ...session })
  osc('working')
  server.dropStatusEntry(PANE)
  published = []
  await stop(session)
  expect(row()).toMatchObject({ state: 'done', lastAssistantMessage: REPLY })
  expect(row().providerSessionOnly).toBeUndefined()
  expect(published).toEqual([`done:${REPLY}`])
})

it('marks a background shell as watched only while this server reads for its end', async () => {
  const watched = () => row().mainAgent?.shellEndWatched
  const shell = { background_tasks: [{ id: 'task-1', type: 'shell', status: 'running' }] }
  const session = { session_id: 'session-1' }
  await stop({ ...session, ...shell })
  expect(row()).toMatchObject({ state: 'working', workingMode: 'monitoring' })
  expect(watched()).toBeUndefined()

  const transcript = { ...session, transcript_path: join(userDataPath, 'session-1.jsonl') }
  writeFileSync(transcript.transcript_path, '')
  await stop({ ...transcript, ...shell })
  expect(watched()).toBeUndefined()
  const { receivedAt } = row()
  const restated = new Promise<void>((resolve) => {
    server.setListener(({ identityOnly }) => identityOnly && resolve())
  })
  vi.advanceTimersByTime(1_000)
  await restated
  expect(row()).toMatchObject({ state: 'working', workingMode: 'monitoring', receivedAt })
  expect(watched()).toBe(true)
  server.setStatusHooksEnabled(false)
  expect(row()).toMatchObject({ state: 'working', workingMode: 'monitoring', receivedAt })
  expect(watched()).toBeUndefined()
})

it('does not take a relayed claim that a background shell is watched', () => {
  server.ingestRemote(
    {
      paneKey: PANE,
      tabId: 'tab-1',
      worktreeId: 'wt-1',
      source: 'claude',
      hookEventName: 'Stop',
      payload: {
        state: 'working',
        workingMode: 'monitoring',
        prompt: 'remote work',
        agentType: 'claude',
        mainAgent: { state: 'done', shellEndWatched: true, stateStartedAt: Date.now() }
      }
    },
    'wsl-1'
  )
  expect(row()).toMatchObject({ connectionId: 'wsl-1', mainAgent: { state: 'done' } })
  expect(row().mainAgent?.shellEndWatched).toBeUndefined()
})

it('updates a Claude row path on movedFrom after a late old Stop, but leaves a newer or ended row alone', async () => {
  const sessionId = '11111111-1111-4111-8111-111111111112'
  const transcript = (account: string) =>
    join(userDataPath, account, 'projects', '-repo', `${sessionId}.jsonl`)
  const pathZ = transcript('z')
  const pathB = transcript('b')
  const pathC = transcript('c')

  await hook('UserPromptSubmit', {
    prompt: 'account work',
    session_id: sessionId,
    transcript_path: pathZ
  })
  const launchedAt = Date.now()
  vi.advanceTimersByTime(10)
  await stop({ session_id: sessionId, transcript_path: pathZ })
  const before = row()

  server.recordLaunchResumeIdentity({
    paneKey: PANE,
    worktreeId: 'wt-1',
    agentType: 'claude',
    providerSession: { key: 'session_id', id: sessionId, transcriptPath: pathB },
    movedFrom: pathZ,
    launchedAt
  })
  const after = row()
  expect(after.providerSession).toEqual({
    key: 'session_id',
    id: sessionId,
    transcriptPath: pathB
  })
  const { providerSession: _beforeSession, ...beforeRest } = before
  const { providerSession: _afterSession, ...afterRest } = after
  expect(afterRest).toEqual(beforeRest)

  await hook('SessionStart', {
    source: 'resume',
    session_id: sessionId,
    transcript_path: pathC
  })
  const onC = row()
  expect(onC.providerSession?.transcriptPath).toBe(pathC)
  server.recordLaunchResumeIdentity({
    paneKey: PANE,
    worktreeId: 'wt-1',
    agentType: 'claude',
    providerSession: { key: 'session_id', id: sessionId, transcriptPath: pathB },
    movedFrom: pathZ,
    launchedAt: Date.now() + 10
  })
  expect(row()).toEqual(onC)

  server.reconcileEndedProcessForPaneKeys([PANE], {
    preserveResumeIdentity: true,
    confirmedExit: 'proven'
  })
  const ended = row()
  expect(ended.agentEnded).toBe(true)
  server.recordLaunchResumeIdentity({
    paneKey: PANE,
    worktreeId: 'wt-1',
    agentType: 'claude',
    providerSession: { key: 'session_id', id: sessionId, transcriptPath: pathB },
    movedFrom: pathC,
    launchedAt: Date.now() + 20
  })
  expect(row()).toEqual(ended)
})
