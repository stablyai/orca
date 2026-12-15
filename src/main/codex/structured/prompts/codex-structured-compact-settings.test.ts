import { describe, expect, it } from 'vitest'
import { CodexAppliedSettings } from '../catalog/codex-structured-applied-settings'
import { CodexAppServerRequestError } from '../../app-server/codex-app-server-request-error'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import { compactCodexStructuredSession } from './codex-structured-prompt-ownership'

function fakeSession(refuseSettings = false) {
  const calls: { method: string; params: Record<string, unknown> }[] = []
  const appliedSettings = new CodexAppliedSettings()
  appliedSettings.observe({ model: 'model-a', effort: 'high' })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: compact reads only these session fields
  const session = {
    threadId: 'thread-1',
    fence: 1,
    acquisitionGeneration: 'gen-1',
    ended: false,
    appliedSettings,
    appliedTurnOptions: { model: 'model-a', effort: 'high' },
    appliedTurnInputOptions: { model: 'model-a', effort: 'high' },
    connection: {
      closed: false,
      request: async (method: string, params: Record<string, unknown>) => {
        calls.push({ method, params })
        if (method === 'thread/settings/update') {
          if (refuseSettings) {
            throw new CodexAppServerRequestError(method, -32602, 'unknown model')
          }
          // Codex reports the thread's new settings once the update lands.
          queueMicrotask(() => appliedSettings.observe({ model: params.model, effort: 'high' }))
        }
        return {}
      }
    }
  } as unknown as CodexSession
  return { session, calls }
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the Codex compact path only forwards the command to the absent translator
const command = { turnId: 'turn-1' } as never

describe('compactCodexStructuredSession', () => {
  it('applies a model picked since the last message before compacting', async () => {
    const { session, calls } = fakeSession()
    const admission = await compactCodexStructuredSession(
      session,
      { sessionId: 's', fence: 1, executionOptions: { model: 'model-b' }, command },
      1_000
    )
    expect(admission.state).toBe('accepted')
    expect(calls.map((call) => call.method)).toEqual([
      'thread/settings/update',
      'thread/compact/start'
    ])
    expect(calls[0].params).toMatchObject({ threadId: 'thread-1', model: 'model-b' })
    expect(session.appliedTurnOptions).toMatchObject({ model: 'model-b' })
  })

  it('compacts without a settings write when the selection is already applied', async () => {
    const { session, calls } = fakeSession()
    await compactCodexStructuredSession(
      session,
      { sessionId: 's', fence: 1, executionOptions: { model: 'model-a' }, command },
      1_000
    )
    expect(calls.map((call) => call.method)).toEqual(['thread/compact/start'])
  })

  it('does not compact with the old model when Codex refuses the picked one', async () => {
    const { session, calls } = fakeSession(true)
    const admission = await compactCodexStructuredSession(
      session,
      { sessionId: 's', fence: 1, executionOptions: { model: 'model-b' }, command },
      1_000
    )
    expect(admission.state).toBe('rejected')
    expect(calls.map((call) => call.method)).toEqual(['thread/settings/update'])
    expect(session.appliedTurnOptions).toMatchObject({ model: 'model-a' })
  })
})
