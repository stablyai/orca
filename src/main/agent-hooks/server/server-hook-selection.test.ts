import { appendFileSync, mkdirSync, mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as tmuxProbe from '../../../shared/agent-hook-listener/presence/tmux-host-attachment-probe'
import { tmuxInnerSubject } from '../../../shared/agent-hook-listener/presence/tmux-selected-status'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentHookServer } from './agent-hook-server'
import {
  buildBody,
  PANE,
  GOOD_PANE,
  FRESH_PANE,
  postHookEvent
} from './testing/server.test-fixtures'
import { lookupOpenCodeSessionPane } from '../../../shared/agent-hook-listener/opencode-session-registry'
import type { SpoolRecord } from '../../../shared/agent-hook-listener/transport/agent-hook-spool'
import { paneKeyPtyId } from '../../ipc/pty/pane/key-state'
import {
  applyHookSettings,
  hookServerSettings,
  localAgentHookFilter
} from '../installation/agent-hook-host-settings'
import type { OpenCodeBinderLoopDeps } from './server-opencode-binder'

class FixtureServer extends AgentHookServer {
  constructor() {
    super()
    this.binder({
      dbPath: () => ':memory:',
      listSessions: async () => [],
      listPanes: () => [],
      sweep: async () => []
    })
  }
  binder(deps: Partial<OpenCodeBinderLoopDeps>) {
    this._setOpenCodeBinderDepsForTests(deps)
  }
  replay(record: SpoolRecord) {
    return this.ingestSpoolRecord(record)
  }
  boundPane(id: string) {
    return lookupOpenCodeSessionPane(this.state, id)?.paneKey
  }
  innerStatus(subject: ReturnType<typeof tmuxInnerSubject>) {
    return this.canonicalStatusStore.getParent(subject)?.status
  }
  round?: Promise<number>
  protected override runOpenCodeBinderRoundOnce() {
    this.round = super.runOpenCodeBinderRoundOnce()
    return this.round
  }
}

const select = (
  ...selectedHookIds: ('muse' | 'pi' | 'claude' | 'openclaude' | 'opencode' | 'opencode2')[]
) =>
  localAgentHookFilter({
    agentStatusHooksEnabled: true,
    agentHookAdmission: { version: 3, phase: 'settled', selectedHookIds }
  })

const START = Date.parse('2026-01-01T00:00:00Z')

let server: FixtureServer
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(START)
})
afterEach(() => {
  paneKeyPtyId.delete(PANE)
  server.stop()
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

it('retires a denied Muse poll while a selected pane still receives its question', async () => {
  using data = mkdtempDisposableSync(join(tmpdir(), 'muse-hooks-'))
  vi.stubEnv('XDG_DATA_HOME', data.path)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  server = new FixtureServer()
  await server.start({ allowLocalHook: select('muse', 'pi') })
  const logs: string[] = []
  for (const [paneKey, tabId, suffix] of [
    [PANE, 'tab-1', '1'],
    [GOOD_PANE, 'tab-good', '2']
  ]) {
    const id = `00000000-0000-7000-8000-00000000000${suffix}`
    const dir = join(data.path, 'muse/sessions/1970/01/01', id)
    mkdirSync(dir, { recursive: true })
    const log = join(dir, 'session.jsonl')
    logs.push(log)
    writeFileSync(log, '')
    await postHookEvent(
      server,
      buildBody(
        {
          hook_event_name: 'UserPromptSubmit',
          session_id: id,
          prompt: 'test'
        },
        { paneKey, tabId }
      ),
      '/hook/muse'
    )
    expect(server.getStatusSnapshotForPane(paneKey)[0]?.state).toBe('working')
  }
  const selected = select('pi')
  server.setStatusHooksEnabled(
    true,
    (agent, pane) => pane === GOOD_PANE || selected?.(agent, pane) === true
  )
  const event = {
    kind: 'user_input_prompt_requested',
    prompt_id: 'q',
    questions: [{ question: 'continue?' }]
  }
  for (const log of logs) {
    writeFileSync(log, `${JSON.stringify({ payload: { event } })}\n`)
  }
  await vi.advanceTimersByTimeAsync(1100)
  expect(server.getStatusSnapshotForPane(PANE)[0]?.state).toBe('working')
  expect(server.getStatusSnapshotForPane(GOOD_PANE)[0]?.state).toBe('waiting')
})

it('applies helper transcript stops only to still selected Claude panes', async () => {
  using data = mkdtempDisposableSync(join(tmpdir(), 'helper-hooks-'))
  server = new FixtureServer()
  await server.start({ allowLocalHook: select('claude', 'openclaude') })
  const working = (pane: string) =>
    server['state'].claudeSubagentRosterByPaneKey.get(pane)?.has('child') ?? false
  const transcripts: string[] = []
  for (const [paneKey, tabId, agent] of [
    [PANE, 'tab-1', 'claude'],
    [GOOD_PANE, 'tab-good', 'openclaude']
  ]) {
    const dir = join(data.path, `.${agent}`, 'projects', 'test')
    mkdirSync(dir, { recursive: true })
    const transcript_path = join(dir, `${tabId}.jsonl`)
    transcripts.push(transcript_path)
    writeFileSync(transcript_path, '')
    for (const event of [
      { hook_event_name: 'UserPromptSubmit', prompt: 'test' },
      { hook_event_name: 'SubagentStart', agent_id: 'child', agent_type: 'Explore' }
    ]) {
      await postHookEvent(
        server,
        buildBody({ ...event, session_id: tabId, transcript_path }, { paneKey, tabId })
      )
    }
    expect(working(paneKey)).toBe(true)
  }
  server.setStatusHooksEnabled(true, select('openclaude'))
  const stop = {
    type: 'queue-operation',
    operation: 'enqueue',
    timestamp: new Date(START + 1000).toISOString(),
    content:
      '<task-notification><task-id>child</task-id><status>completed</status></task-notification>'
  }
  for (const transcript of transcripts) {
    appendFileSync(transcript, `${JSON.stringify(stop)}\n`)
  }
  for (const pane of [PANE, GOOD_PANE]) {
    await server['claudeHelperKills'].poll(pane)
  }
  expect([working(PANE), working(GOOD_PANE)]).toEqual([true, false])
})

it('drops a delayed Claude Stop reply and model only for the deselected pane', async () => {
  using data = mkdtempDisposableSync(join(tmpdir(), 'claude-hooks-'))
  const dir = join(data.path, '.claude', 'projects', 'test')
  mkdirSync(dir, { recursive: true })
  server = new FixtureServer()
  await server.start({ allowLocalHook: select('claude', 'pi') })
  const transcripts: string[] = []
  for (const [paneKey, tabId] of [
    [PANE, 'tab-1'],
    [GOOD_PANE, 'tab-good']
  ]) {
    const transcript = join(dir, `${tabId}.jsonl`)
    transcripts.push(transcript)
    writeFileSync(transcript, '')
    const session = { session_id: tabId, transcript_path: transcript }
    for (const hook_event_name of ['UserPromptSubmit', 'Stop']) {
      await postHookEvent(
        server,
        buildBody({ ...session, hook_event_name, prompt: 'test' }, { paneKey, tabId }),
        '/hook/claude'
      )
    }
    expect(server.getStatusSnapshotForPane(paneKey)[0]?.state).toBe('done')
  }
  const selected = select('pi')
  server.setStatusHooksEnabled(
    true,
    (agent, pane) => pane === GOOD_PANE || selected?.(agent, pane) === true
  )
  const reply = {
    type: 'assistant',
    message: {
      role: 'assistant',
      model: 'model-x',
      content: [{ type: 'text', text: 'late message' }]
    }
  }
  for (const transcript of transcripts) {
    appendFileSync(transcript, `${JSON.stringify(reply)}\n`)
  }
  await vi.waitFor(() => {
    expect(server.getStatusSnapshotForPane(GOOD_PANE)[0]).toMatchObject({
      lastAssistantMessage: 'late message',
      model: 'model-x'
    })
  })
  const denied = server.getStatusSnapshotForPane(PANE)[0]
  expect(denied?.lastAssistantMessage).toBeUndefined()
  expect(denied?.model).toBeUndefined()
})

it('blocks cached local hooks after deselection while accepting the selected sibling and relay posts', async () => {
  server = new FixtureServer()
  await server.start({ allowLocalHook: select('pi', 'opencode2') })
  const pi = buildBody({
    hook_event_name: 'before_agent_start',
    session_id: 'pi-session',
    prompt: 'first'
  })
  await postHookEvent(server, pi, '/hook/pi')
  expect(server.getStatusSnapshotForPane(PANE)[0]?.prompt).toBe('first')
  server.setStatusHooksEnabled(true, select('opencode2'))
  const denied = {
    ...buildBody({ ...pi.payload, prompt: 'ignored' }, { paneKey: GOOD_PANE, tabId: 'tab-good' }),
    connectionId: 'wsl:Ubuntu'
  }
  await postHookEvent(server, denied, '/hook/pi')
  await server.replay({ ...denied, source: 'pi', receivedAt: START })
  expect(server.getStatusSnapshotForPane(GOOD_PANE)).toEqual([])
  const sibling = buildBody(
    { hook_event_name: 'SessionStart', sessionID: 'ses-live' },
    { paneKey: GOOD_PANE, tabId: 'tab-good' }
  )
  await postHookEvent(server, sibling, '/hook/opencode2')
  expect(server.getStatusSnapshotForPane(GOOD_PANE)[0]?.agentType).toBe('opencode2')
  server.setStatusHooksEnabled(true, select('pi'))
  await server.replay({
    ...pi,
    paneKey: FRESH_PANE,
    tabId: 'tab-fresh',
    source: 'pi',
    receivedAt: START
  })
  expect(server.getStatusSnapshotForPane(FRESH_PANE)[0]?.agentType).toBe('pi')
  server.setStatusHooksEnabled(true, select('claude'))
  for (const connectionId of ['wsl:Ubuntu', 'ssh-host']) {
    const paneKey = `${connectionId.replace(':', '-')}:11111111-1111-4111-8111-111111111111`
    server.ingestRemote(
      { paneKey, source: 'pi', payload: { agentType: 'pi', state: 'working', prompt: 'guest' } },
      connectionId
    )
    expect(server.getStatusSnapshotForPane(paneKey)[0]?.prompt).toBe('guest')
  }
})

it('defaults unattributed live and replayed hooks to Claude', async () => {
  server = new FixtureServer()
  await server.start({ allowLocalHook: select('pi') })
  const body = buildBody({
    hook_event_name: 'UserPromptSubmit',
    session_id: 'unknown',
    prompt: 'live'
  })
  await postHookEvent(server, body)
  expect(server.getStatusSnapshotForPane(PANE)).toEqual([])
  server.setStatusHooksEnabled(true, select('openclaude'))
  await postHookEvent(server, body)
  await server.replay({ ...body, source: 'claude', receivedAt: START })
  expect(server.getStatusSnapshotForPane(PANE)).toEqual([])
  server.setStatusHooksEnabled(true, select('claude'))
  await postHookEvent(server, body)
  expect(server.getStatusSnapshotForPane(PANE)[0]?.prompt).toBe('live')
  await server.replay({
    ...body,
    payload: { ...body.payload, prompt: 'replay' },
    source: 'claude',
    receivedAt: START
  })
  expect(server.getStatusSnapshotForPane(PANE)[0]?.prompt).toBe('replay')
})

it('separates OpenClaude and Claude on their shared live and replay route', async () => {
  server = new FixtureServer()
  const runtime = {
    getPaneTerminalAgent: () => 'openclaude' as const,
    getTrackedPtyTitle: () => null
  }
  await server.start(hookServerSettings({ agentStatusHooksEnabled: true }, () => runtime))
  paneKeyPtyId.set(PANE, 'pty')
  applyHookSettings(server, {
    agentStatusHooksEnabled: true,
    agentHookAdmission: { version: 3, phase: 'settled', selectedHookIds: ['openclaude'] }
  })
  const prompt = (name: string) => ({
    hook_event_name: 'UserPromptSubmit',
    session_id: name,
    prompt: name
  })
  const open = buildBody(prompt('open'))
  const claude = buildBody(prompt('claude'), { paneKey: GOOD_PANE, tabId: 'tab-good' })
  await postHookEvent(server, claude)
  await postHookEvent(server, open)
  expect(server.getStatusSnapshotForPane(GOOD_PANE)).toEqual([])
  expect(server.getStatusSnapshotForPane(PANE)[0]?.prompt).toBe('open')
  const replay = (agent: string) =>
    server.replay({
      ...buildBody(
        { ...prompt(agent), transcript_path: `/fixture/.${agent}/projects/p/s.jsonl` },
        { paneKey: FRESH_PANE, tabId: 'tab-fresh' }
      ),
      source: 'claude',
      receivedAt: START
    })
  await replay('claude')
  expect(server.getStatusSnapshotForPane(FRESH_PANE)).toEqual([])
  server.setStatusHooksEnabled(true, select('claude'))
  await replay('openclaude')
  expect(server.getStatusSnapshotForPane(FRESH_PANE)).toEqual([])
  await postHookEvent(server, { ...open, payload: prompt('denied') })
  await postHookEvent(server, claude)
  expect(server.getStatusSnapshotForPane(PANE)[0]?.prompt).toBe('open')
  expect(server.getStatusSnapshotForPane(GOOD_PANE)[0]?.prompt).toBe('claude')
  server.setStatusHooksEnabled(true, select('openclaude'))
  await replay('openclaude')
  expect(server.getStatusSnapshotForPane(FRESH_PANE)[0]?.prompt).toBe('openclaude')
})

it('publishes a retained tmux attachment after its agent is reselected', async () => {
  server = new FixtureServer()
  await server.start({ allowLocalHook: select('opencode', 'opencode2') })
  const scope = {
    executionHostId: 'local',
    wslDistro: null,
    workspaceId: 'wt-1',
    workspaceKind: 'folder'
  } as const
  server.setTmuxManagedPtyResolver(async () => ({ pid: 42, incarnation: 'fixture', scope }))
  let pane = '%1'
  const tty = { tty: 'pts/1', tpgid: 43, startTime: '1', stat: 'S' }
  using _probe = vi.spyOn(tmuxProbe, 'probeTmuxHostAttachments').mockImplementation(async () => ({
    clients: [{ pid: 43, pane }],
    rows: [
      { ...tty, pid: 42, ppid: 1, command: 'sh' },
      { ...tty, pid: 43, ppid: 42, pgid: 43, command: 'tmux' }
    ]
  }))
  for (const [source, inner] of [
    ['opencode', '%1'],
    ['opencode2', '%2']
  ]) {
    const tmux = { pane: inner, socket: '/fixture/tmux' }
    const body = { ...buildBody({ hook_event_name: 'SessionStart', sessionID: source }), tmux }
    await postHookEvent(server, body, `/hook/${source}`)
    expect(server.innerStatus(tmuxInnerSubject(scope, PANE, tmux))?.agentType).toBe(source)
  }
  const projected = () => server.getStatusSnapshotForPane(PANE)[0]?.agentType
  expect(projected()).toBe('opencode')
  server.setStatusHooksEnabled(true, select('opencode'))
  pane = '%2'
  vi.setSystemTime(START + 1000)
  await server['owner'].refresh()
  expect(projected()).toBe('opencode')
  server.setStatusHooksEnabled(true, select('opencode', 'opencode2'))
  vi.setSystemTime(START + 2000)
  await server['owner'].refresh()
  expect(projected()).toBe('opencode2')
})

it('rejects a deselected tmux source before it creates an inner status row', async () => {
  server = new FixtureServer()
  await server.start({ allowLocalHook: select('opencode2') })
  const scope = {
    executionHostId: 'local',
    wslDistro: null,
    workspaceId: 'wt-1',
    workspaceKind: 'folder'
  } as const
  const tmux = { pane: '%1', socket: '/fixture/tmux' }
  server.setTmuxManagedPtyResolver(async () => ({ pid: 42, incarnation: 'fixture', scope }))
  const body = { ...buildBody({ hook_event_name: 'SessionStart', sessionID: 'session' }), tmux }
  await postHookEvent(server, body, '/hook/opencode')
  expect(server.innerStatus(tmuxInnerSubject(scope, PANE, tmux))).toBeUndefined()
})

it.each([false, true])(
  'drops a tmux post deselected during PTY lookup (filtered start %s)',
  async (filtered) => {
    server = new FixtureServer()
    await server.start({ allowLocalHook: filtered ? select('opencode') : undefined })
    const resolving = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const scope = {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: 'wt-1',
      workspaceKind: 'folder'
    } as const
    server.setTmuxManagedPtyResolver(async () => {
      resolving.resolve()
      await release.promise
      return { pid: 42, incarnation: 'fixture', scope }
    })
    const tmux = { pane: '%1', socket: '/fixture/tmux' }
    const body = { ...buildBody({ hook_event_name: 'SessionStart', sessionID: 'session' }), tmux }
    const post = postHookEvent(server, body, '/hook/opencode')
    await resolving.promise
    server.setStatusHooksEnabled(true, select('pi'))
    release.resolve()
    await post
    expect(server.innerStatus(tmuxInnerSubject(scope, PANE, tmux))).toBeUndefined()
  }
)

const paneAgents = [undefined, 'openclaude'] as const
it.each(paneAgents)('checks only Claude for view and usage on a %s pane', async (agent) => {
  server = new FixtureServer()
  await server.start({ allowLocalHook: select('claude', 'pi'), hookPaneAgent: () => agent })
  await postHookEvent(
    server,
    buildBody({
      session_id: 'session',
      hook_event_name: 'UserPromptSubmit',
      prompt: 'launch',
      transcript_path: '/fixture/.claude/projects/p/s.jsonl'
    })
  )
  const usage: number[] = []
  server.setClaudeStatusLineListener((event) => usage.push(event.fiveHour?.used_percentage ?? 0))
  async function post(path: string, body: unknown) {
    const env = server.buildPtyEnv()
    const response = await fetch(`http://127.0.0.1:${env.ORCA_AGENT_HOOK_PORT}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Orca-Agent-Hook-Token': env.ORCA_AGENT_HOOK_TOKEN,
        Connection: 'close'
      },
      body: JSON.stringify(body)
    })
    await response.text()
  }
  const identity = { paneKey: PANE, sessionId: 'session', instanceId: 'instance' }
  const status = (used_percentage: number) =>
    post('/statusline/claude', {
      paneKey: PANE,
      payload: JSON.stringify({ rate_limits: { five_hour: { used_percentage } } })
    })
  await post('/claude/agent-view', {
    ...identity,
    action: 'register',
    keybindings: JSON.stringify({
      bindings: [{ context: 'Chat', bindings: { 'ctrl+alt+g': 'command:orca-agent-view' } }]
    }),
    view: { agentId: 'child', revision: 1 }
  })
  await status(25)
  expect(server.claudeAgentViews.subagentViewSessions.get(PANE)).toBe('session')
  server.setStatusHooksEnabled(true, select('pi', 'openclaude'))
  await post('/claude/agent-view', { ...identity, action: 'observe', view: { revision: 2 } })
  await status(75)
  expect(server.claudeAgentViews.subagentViewSessions.get(PANE)).toBe('session')
  expect(usage).toEqual([25])
})

it('invalidates a binder sweep when the last OpenCode selection disappears', async () => {
  server = new FixtureServer()
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const row = { id: 'ses-bind', directory: '/project', createdAtMs: 2, parentId: null }
  server.binder({
    listSessions: async () => [row],
    listPanes: () => [{ paneKey: PANE, directory: '/project', shellPid: 1, worktreeId: 'wt-1' }],
    sweep: async () => {
      started.resolve()
      await release.promise
      return [
        {
          pid: 2,
          ppid: 1,
          startedAtMs: 1,
          executable: 'opencode',
          argv: ['opencode', '--session', row.id]
        }
      ]
    }
  })
  await server.start({ allowLocalHook: select('pi') })
  server.setStatusHooksEnabled(true, select('opencode'))
  await started.promise
  server.setStatusHooksEnabled(true, select('pi'))
  release.resolve()
  await server.round
  expect(server.boundPane(row.id)).toBeUndefined()
  server.setStatusHooksEnabled(true, select('opencode'))
  await server.round
  expect(server.boundPane(row.id)).toBe(PANE)
})

it('never starts or authorizes the OpenCode 1 binder from a v2-only pane', async () => {
  server = new FixtureServer()
  const id = 'ses-v1'
  server.binder({
    listSessions: async () => [{ id, directory: '/project', createdAtMs: 2, parentId: null }],
    listPanes: () => [{ paneKey: PANE, directory: '/project', shellPid: 1, worktreeId: 'wt-1' }],
    sweep: async () => [
      {
        pid: 2,
        ppid: 1,
        startedAtMs: 1,
        executable: 'opencode',
        argv: ['opencode', '--session', id]
      }
    ]
  })
  await server.start({ allowLocalHook: select('pi') })
  server.setStatusHooksEnabled(true, select('opencode2'))
  await postHookEvent(
    server,
    buildBody({ hook_event_name: 'SessionStart', sessionID: 'ses-v2' }),
    '/hook/opencode2'
  )
  expect(server.getStatusSnapshotForPane(PANE)[0]?.agentType).toBe('opencode2')
  expect(server.round).toBeUndefined()
  server.setStatusHooksEnabled(true, select('opencode', 'opencode2'))
  const first = server.round
  await first
  expect(server.boundPane(id)).toBe(PANE)
  server.setStatusHooksEnabled(true, select('opencode'))
  expect(server.round).toBe(first)
})
