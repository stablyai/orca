import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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

  it('never opens after a stop that arrived while it was held', async () => {
    await server.start({ env: 'production', userDataPath: join(root, 'orca'), holdIngress: true })
    server.stop()
    await server.openHeldIngress()
    expect(server.buildPtyEnv().ORCA_AGENT_HOOK_PORT).toBeUndefined()
    expect(existsSync(server.endpointFilePath ?? '')).toBe(false)
  })
})
