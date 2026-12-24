import { describe, expect, it } from 'vitest'
import type { AiVaultSession } from '../../../shared/ai-vault/contracts/ai-vault-types'
import { createAiVaultServicePendingCall } from './session-scanner-service-client-state'
import {
  answerAiVaultServiceCall,
  sendAiVaultServiceCall
} from './session-scanner-service-request-deadline'

const session = (filePath: string): AiVaultSession => ({
  id: filePath,
  executionHostId: 'local',
  agent: 'claude',
  sessionId: filePath,
  title: filePath,
  cwd: null,
  branch: null,
  model: null,
  filePath,
  codexHome: null,
  createdAt: null,
  updatedAt: null,
  modifiedAt: '2026-01-01T00:00:00.000Z',
  messageCount: 1,
  totalTokens: 0,
  previewMessages: [],
  queuedMessageCount: 0,
  subagentTranscriptCount: 0,
  resumeCommand: '',
  subagent: null
})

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
    expect(resolved).toMatchObject({
      result: { sessions: [{ filePath: 'a' }, { filePath: 'b' }, { filePath: 'c' }] }
    })
  })
})
