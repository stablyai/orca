import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { Server } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../agent-hook-server'
import { buildBody, postHookEvent } from './server.test-fixtures'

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

  it('gives a live agent nowhere to report until it is opened, then takes the same hook', async () => {
    const taken = vi.fn()
    server.subscribeEnrichedStatus(taken)
    await server.start({ env: 'production', userDataPath: join(root, 'orca'), holdIngress: true })

    // No port and no endpoint file: a running agent's hook has no address to reach.
    expect(server.buildPtyEnv().ORCA_AGENT_HOOK_PORT).toBeUndefined()
    expect(existsSync(server.endpointFilePath ?? '')).toBe(false)
    await expect(postHookEvent(server, WORKING)).rejects.toThrow()
    expect(taken).not.toHaveBeenCalled()
    expect(server.getStatusSnapshot()).toEqual([])

    await server.openHeldIngress()
    expect(existsSync(server.endpointFilePath ?? '')).toBe(true)
    expect((await postHookEvent(server, WORKING)).status).toBe(204)
    expect(taken).toHaveBeenCalledWith(
      expect.objectContaining({ payload: expect.objectContaining({ state: 'working' }) })
    )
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

  it('never binds after a stop that arrived while it was held', async () => {
    const listen = vi.spyOn(Server.prototype, 'listen')
    await server.start({ env: 'production', userDataPath: join(root, 'orca'), holdIngress: true })
    // Enabling status hooks must not start listener-bound work on a held server either.
    server.setStatusHooksEnabled(true)
    server.stop()
    await server.openHeldIngress()
    expect(listen).not.toHaveBeenCalled()
    expect(server.buildPtyEnv().ORCA_AGENT_HOOK_PORT).toBeUndefined()
    expect(existsSync(server.endpointFilePath ?? '')).toBe(false)
  })
})
