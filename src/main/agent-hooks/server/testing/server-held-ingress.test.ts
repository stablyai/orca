import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../agent-hook-server'
import { retireRestoredStatusesWithDeadTerminals } from '../../observations/restored-status-dead-terminal-sweep'
import { buildBody, PANE, postHookEvent } from './server.test-fixtures'

vi.mock('../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

const WORKING = buildBody({ hook_event_name: 'UserPromptSubmit', prompt: 'rename this branch' })

describe('a hook server started with its ingress held', () => {
  let root: string
  let server: AgentHookServer

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'orca-held-ingress-'))
    server = new AgentHookServer()
  })

  afterEach(() => {
    server.stop()
    rmSync(root, { recursive: true, force: true })
  })

  it('leaves hooks queued while no server ran unread until it is opened', async () => {
    const spool = join(root, 'orca', 'agent-hooks', 'spool')
    mkdirSync(spool, { recursive: true })
    const queued = join(spool, 'pane-queued.jsonl')
    // ast-grep-ignore: test-no-wall-clock -- the spool drops records older than a week by the real clock
    const record = `${JSON.stringify({ paneKey: 'tab:queued', source: 'codex', receivedAt: Date.now(), payload: { state: 'done' } })}\n`
    writeFileSync(queued, record)

    await server.start({ env: 'production', userDataPath: join(root, 'orca'), holdIngress: true })
    expect(dirname(server.endpointFilePath ?? '')).toBe(dirname(spool))
    // A held server that is then stopped must leave the queue for the build that serves next, whatever reads its state.
    await server.readRestoredAgentStatus('tab:queued')
    expect(readFileSync(queued, 'utf8')).toBe(record)

    // An open that coincides with such a read still drains the queue itself.
    const reading = server.readRestoredAgentStatus('tab:queued')
    await server.openHeldIngress()
    await reading
    expect(readFileSync(queued)).toHaveLength(0)
  })

  it('keeps the saved agent status when it is stopped while still held', async () => {
    const userDataPath = join(root, 'orca')
    await server.start({ env: 'production', userDataPath })
    expect((await postHookEvent(server, WORKING)).status).toBe(204)
    const saved = server.getStatusSnapshot()
    expect(saved).toHaveLength(1)
    server.stop()

    server = new AgentHookServer()
    await server.start({ env: 'production', userDataPath, holdIngress: true })
    server.stop()

    server = new AgentHookServer()
    await server.start({ env: 'production', userDataPath })
    expect(server.getStatusSnapshot()).toMatchObject([{ paneKey: saved[0].paneKey }])
  })

  it('keeps work replayed from the spool unconfirmed, so a terminal lost with the old host retires it', async () => {
    const userDataPath = join(root, 'orca')
    await server.start({ env: 'production', userDataPath })
    expect((await postHookEvent(server, WORKING)).status).toBe(204)
    server.stop()

    const spool = join(userDataPath, 'agent-hooks', 'spool')
    mkdirSync(spool, { recursive: true })
    const tool = buildBody({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: {} })
    // ast-grep-ignore: test-no-wall-clock -- the spool drops records older than a week by the real clock
    const record = { ...tool, source: 'claude', receivedAt: Date.now() }
    writeFileSync(join(spool, 'pane-1.jsonl'), `${JSON.stringify(record)}\n`)

    server = new AgentHookServer()
    await server.start({ env: 'production', userDataPath, holdIngress: true })
    await server.openHeldIngress()
    expect(server.getStatusSnapshot()).toMatchObject([{ paneKey: PANE, state: 'working' }])
    expect(server.listUnconfirmedRestoredStatuses()).toMatchObject([{ paneKey: PANE }])

    const retired = await retireRestoredStatusesWithDeadTerminals({
      server,
      probePtyLiveness: async () => false,
      isLocalExecutionHost: () => true,
      getBoundPtyIdForPaneKey: () => undefined,
      getPersistedPtyIdForPaneKey: () => 'pty-lost-with-old-host'
    })
    expect(retired).toBe(1)
    expect(server.getStatusSnapshot().filter((row) => row.state !== 'done')).toEqual([])
  })
})
