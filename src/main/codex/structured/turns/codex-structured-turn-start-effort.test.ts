// A model-only turn/start reconciles the previous effort to a listed level: the wire carries the
// reconciled level and applied state records it (not the stale saved pick the fallback revived).
import { describe, expect, it, vi } from 'vitest'

vi.mock('./codex-structured-turn-permission', () => ({
  admitCodexTurnPermission: async (
    _host: unknown,
    _admit: unknown,
    write: (permission: Record<string, unknown>) => { response: Promise<unknown> }
  ) => write({}).response
}))
vi.mock('./codex-structured-turn-open-wait', () => ({
  codexRunningOrOpeningTurn: async () => null,
  codexStopTarget: () => null
}))

import { createCodexDispatchEchoes } from './codex-structured-dispatch-echo'
import { dispatchCodexTurn } from './codex-structured-turn-start'

const body = {
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: 'go' }]
} satisfies Parameters<typeof dispatchCodexTurn>[1]['body']

const listedRow = {
  id: 'gpt-6.3-astra',
  label: 'gpt-6.3-astra',
  isDefault: true,
  efforts: [{ value: 'low' }, { value: 'medium' }]
}

describe('dispatchCodexTurn effort reconciliation', () => {
  it('sends and records the reconciled effort instead of the stale saved pick', async () => {
    const payloads: Record<string, unknown>[] = []
    const host = {
      threadId: 'thread',
      options: new Map(),
      appliedTurnOptions: { model: 'gpt-6.3-astra', effort: 'high' },
      appliedTurnInputOptions: {},
      catalogAccess: { read: () => ({ models: [listedRow] }) },
      dispatchEchoes: createCodexDispatchEchoes(),
      connection: {
        request: vi.fn((_method: string, payload: Record<string, unknown>) => {
          payloads.push(payload)
          return Promise.resolve({ turn: { id: 'turn-1' } })
        })
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the dispatch reads only these host fields.
    const codexHost = host as unknown as Parameters<typeof dispatchCodexTurn>[0]

    const outcome = await dispatchCodexTurn(
      codexHost,
      { body, clientMessageId: 'm1', sessionId: 'chat' },
      1000
    )

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the wire payload is untyped; turn start builds this exact shape.
    const collaborationMode = payloads[0].collaborationMode as {
      settings: { model?: string; reasoning_effort?: string | null }
    }
    expect(collaborationMode.settings.model).toBe('gpt-6.3-astra')
    expect(collaborationMode.settings.reasoning_effort).toBe('medium')
    if (outcome.state !== 'admitted') {
      throw new Error('turn was not admitted')
    }
    expect(outcome.ranOptions?.effort).toBe('medium')
    expect(host.appliedTurnOptions.effort).toBe('medium')
    expect(host.appliedTurnOptions.model).toBe('gpt-6.3-astra')
  })
})
