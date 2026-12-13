import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../../../agent-hook-server'
import { buildBody, postHookEvent } from '../../server.test-fixtures'

vi.mock('../../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

describe('custom agent hook route', () => {
  let root: string
  let server: AgentHookServer

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'orca-custom-agent-'))
    server = new AgentHookServer()
    await server.start({ env: 'production', userDataPath: join(root, 'orca') })
  })

  afterEach(() => {
    server.stop()
    rmSync(root, { recursive: true, force: true })
  })

  const statuses = () => server.getStatusSnapshot().map((row) => `${row.agentType}:${row.state}`)

  it('advances a pane through a turn under the self-declared agent id', async () => {
    const seen: string[][] = []
    for (const event of ['UserPromptSubmit', 'PermissionRequest', 'Stop']) {
      const body = buildBody({ hook_event_name: event, custom_agent_id: 'my-agent' })
      expect((await postHookEvent(server, body, '/hook/custom')).status).toBe(204)
      seen.push(statuses())
    }
    expect(seen).toEqual([['my-agent:working'], ['my-agent:waiting'], ['my-agent:done']])
  })

  it('drops ids that would impersonate a built-in agent or break the label', async () => {
    for (const id of [
      'claude',
      'constructor',
      'codex',
      'unknown',
      'My-Agent',
      'a'.repeat(33),
      'x\nclaude',
      42
    ]) {
      await postHookEvent(
        server,
        buildBody({ hook_event_name: 'UserPromptSubmit', custom_agent_id: id }),
        '/hook/custom'
      )
    }
    expect(statuses()).toEqual([])
  })
})
