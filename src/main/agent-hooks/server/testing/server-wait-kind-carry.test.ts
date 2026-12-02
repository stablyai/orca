import { describe, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../agent-hook-server'
import { PANE } from './server.test-fixtures'

vi.mock('../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

type Internals = {
  writeLegacyStatusRow: (row: unknown) => boolean
  attachStatusTiming: (event: unknown, now: number) => { payload: { waitKind?: string } }
}

function event(state: 'waiting' | 'working', waitKind?: 'approval') {
  return {
    paneKey: PANE,
    worktreeId: 'wt-1',
    connectionId: null,
    payload: { state, prompt: 'p', agentType: 'claude', ...(waitKind ? { waitKind } : {}) }
  }
}

describe('host wait-kind carry', () => {
  it('keeps an approval across a kindless waiting refresh and drops it when work resumes', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test reaches the protected cache-write methods of the real server.
    const server = new AgentHookServer() as unknown as Internals
    const apply = (e: ReturnType<typeof event>, now: number) => {
      const row = server.attachStatusTiming(e, now)
      server.writeLegacyStatusRow(row)
      return row
    }
    expect(apply(event('waiting', 'approval'), 1).payload.waitKind).toBe('approval')
    expect(apply(event('waiting'), 2).payload.waitKind).toBe('approval')
    expect(apply(event('working'), 3).payload.waitKind).toBeUndefined()
  })
})
