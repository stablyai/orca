import { describe, expect, it } from 'vitest'
import type {
  AutomationDispatchResult,
  AutomationRun
} from '../../../shared/automations/history/automation-run'
import { recordRunSession } from './runtime-run-session-state'

function dispatchedRun(sessionKind: 'chat' | 'terminal'): AutomationRun {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: recordRunSession reads only these fields.
  return {
    id: 'run',
    automationId: 'automation',
    status: 'dispatched',
    sessionKind,
    error: null,
    createdAt: 1,
    dispatchedAt: 1
  } as AutomationRun
}

async function closedStatus(sessionKind: 'chat' | 'terminal'): Promise<string> {
  const writes: AutomationDispatchResult[] = []
  const service = {
    markDispatchResult: async (result: AutomationDispatchResult) => {
      writes.push(result)
      return dispatchedRun(sessionKind)
    }
  }
  await recordRunSession(
    service,
    dispatchedRun(sessionKind),
    { phase: 'closed', since: 2, closedReason: 'idle' },
    true
  )
  return writes[0].status
}

describe('recordRunSession', () => {
  it('leaves an unfinished chat run its observer result when a timer closes it', async () => {
    expect(await closedStatus('chat')).toBe('dispatched')
    expect(await closedStatus('terminal')).toBe('dispatch_failed')
  })
})
