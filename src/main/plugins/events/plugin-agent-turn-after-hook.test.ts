import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PLUGIN_HOOK_SPECS } from '../../../shared/plugins/events/plugin-hook-payloads'
import type { EnrichedAgentHookEventPayload } from '../../agent-hooks/server/server-types'

const notify = vi.fn()
vi.mock('../hooks/plugin-hook-dispatch', () => ({
  pluginHookWanted: () => true,
  notifyPluginHook: (...args: unknown[]) => notify(...args)
}))

const { notifyAgentTurnAfter } = await import('./plugin-agent-turn-after-hook')

function row(overrides: Record<string, unknown> = {}): EnrichedAgentHookEventPayload {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial test fixture; the hook only reads the fields set here.
  return {
    paneKey: 'tab-1:leaf-1',
    source: 'claude',
    worktreeId: 'wt-1',
    connectionId: null,
    receivedAt: 5,
    stateStartedAt: 5,
    turnStartedAt: 100,
    turnEndedAt: 900,
    payload: {
      state: 'done',
      prompt: 'fix the failing test',
      model: 'claude-x',
      mainAgent: { state: 'done', outcome: 'success', stateStartedAt: 5 }
    },
    ...overrides
  } as unknown as EnrichedAgentHookEventPayload
}

describe('notifyAgentTurnAfter', () => {
  beforeEach(() => notify.mockReset())

  it('reports a finished turn once, in the shape the hook spec accepts', () => {
    notifyAgentTurnAfter(row())
    notifyAgentTurnAfter(row())
    expect(notify).toHaveBeenCalledTimes(1)
    const payload = notify.mock.calls[0][1]
    expect(PLUGIN_HOOK_SPECS['agent.turn.after'].payload.safeParse(payload).success).toBe(true)
    expect(payload).toMatchObject({
      agent: 'claude',
      prompt: 'fix the failing test',
      startedAt: 100
    })
  })

  it('skips replayed, restored and unfinished rows', () => {
    notifyAgentTurnAfter(row({ paneKey: 'a', isReplay: true }))
    notifyAgentTurnAfter(row({ paneKey: 'b', restoredUnconfirmed: true }))
    notifyAgentTurnAfter(row({ paneKey: 'c', turnEndedAt: undefined }))
    notifyAgentTurnAfter(
      row({ paneKey: 'd', payload: { state: 'working', prompt: 'x', mainAgent: undefined } })
    )
    expect(notify).not.toHaveBeenCalled()
  })

  it('reports the next turn on the same pane', () => {
    notifyAgentTurnAfter(row({ paneKey: 'e' }))
    notifyAgentTurnAfter(row({ paneKey: 'e', turnEndedAt: 1500 }))
    expect(notify).toHaveBeenCalledTimes(2)
  })
})
