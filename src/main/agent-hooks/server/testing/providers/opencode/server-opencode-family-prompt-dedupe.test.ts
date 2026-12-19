import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../../../agent-hook-server'
import { buildBody, postHookEvent } from '../../server.test-fixtures'

const trackMock = vi.fn()

vi.mock('../../../../../telemetry/client', () => ({
  track: (...args: unknown[]) => trackMock(...args)
}))
vi.mock('../../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

let root: string
let server: AgentHookServer

beforeEach(async () => {
  trackMock.mockClear()
  root = mkdtempSync(join(tmpdir(), 'orca-opencode-family-prompt-dedupe-'))
  server = new AgentHookServer()
  await server.start({ env: 'production', userDataPath: join(root, 'orca') })
})

afterEach(() => {
  server.stop()
  rmSync(root, { recursive: true, force: true })
})

it.each(['opencode', 'opencode2', 'mimo-code'] as const)(
  'deduplicates %s MessagePart user prompt updates with the same messageID across different text',
  async (source) => {
    const path = `/hook/${source}`
    const first = await postHookEvent(
      server,
      buildBody(
        { role: 'user', text: 'Initial prompt part', messageID: 'msg-1', sessionID: 'ses-1' },
        { hookEventName: 'MessagePart' }
      ),
      path
    )
    const second = await postHookEvent(
      server,
      buildBody(
        {
          role: 'user',
          text: 'Initial prompt part with expanded text',
          messageID: 'msg-1',
          sessionID: 'ses-1'
        },
        { hookEventName: 'MessagePart' }
      ),
      path
    )

    expect(first.status).toBe(204)
    expect(second.status).toBe(204)

    const promptSentCalls = trackMock.mock.calls.filter(([event]) => event === 'agent_prompt_sent')
    expect(promptSentCalls).toHaveLength(1)
    expect(promptSentCalls[0]?.[1]).toMatchObject({ agent_kind: source })

    const nextTurn = await postHookEvent(
      server,
      buildBody(
        { role: 'user', text: 'Follow-up prompt', messageID: 'msg-2', sessionID: 'ses-1' },
        { hookEventName: 'MessagePart' }
      ),
      path
    )
    expect(nextTurn.status).toBe(204)

    const afterNextTurn = trackMock.mock.calls.filter(([event]) => event === 'agent_prompt_sent')
    expect(afterNextTurn).toHaveLength(2)
    expect(afterNextTurn[1]?.[1]).toMatchObject({ agent_kind: source })
  }
)
