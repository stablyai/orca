import { describe, expect, it } from 'vitest'
import type { AiVaultSession } from '../../../shared/ai-vault/contracts/ai-vault-types'
import { createAiVaultServicePendingCall } from './session-scanner-service-client-state'
import {
  answerAiVaultServiceCall,
  sendAiVaultServiceCall
} from './session-scanner-service-request-deadline'

const session = (filePath: string): AiVaultSession =>
  ({ agent: 'claude', filePath, sessionId: filePath }) as AiVaultSession

describe('paged scan answers', () => {
  it('resolves with every page of the latest send, in order', () => {
    let resolved: unknown
    const call = createAiVaultServicePendingCall(
      { id: 1, type: 'request', operation: 'scan', options: {} },
      undefined,
      (value) => (resolved = value),
      () => undefined,
      () => undefined
    )
    const child = { send: () => true }
    sendAiVaultServiceCall(
      child,
      call,
      () => true,
      () => undefined
    )
    answerAiVaultServiceCall(call, { type: 'sessions', id: 1, sessions: [session('stale')] })
    // A respawned child answers the retried send from the start.
    sendAiVaultServiceCall(
      child,
      call,
      () => true,
      () => undefined
    )
    answerAiVaultServiceCall(call, {
      type: 'sessions',
      id: 1,
      sessions: [session('a'), session('b')]
    })
    answerAiVaultServiceCall(call, { type: 'sessions', id: 1, sessions: [session('c')] })
    const done = answerAiVaultServiceCall(call, {
      type: 'result',
      id: 1,
      operation: 'scan',
      value: { result: { sessions: [], issues: [], scannedAt: 'now' }, durationMs: 1, work: null }
    })
    expect(done).toBe(true)
    expect(
      (resolved as { result: { sessions: AiVaultSession[] } }).result.sessions.map(
        (s) => s.filePath
      )
    ).toEqual(['a', 'b', 'c'])
  })
})
