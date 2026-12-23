import { describe, expect, it } from 'vitest'
import { KIRO_COMPACT_REQUEST } from '../../kiro/kiro-session-compaction'
import type { InitializeResponse } from '../generated/acp-protocol.generated'
import { requestAcpCompaction } from './acp-compaction-request'

const SESSION = 'sess_1'
const INITIALIZED: InitializeResponse = {
  protocolVersion: 1,
  agentCapabilities: { _meta: { kiro: { extensionMethods: ['_kiro/session/compact'] } } }
}

/** A compaction request the agent never answers, as a slow summarization looks to the client. */
function neverAnswers(): { connection: { requestExtension: () => Promise<unknown> } } {
  return { connection: { requestExtension: () => new Promise<unknown>(() => {}) } }
}

describe('ACP compaction request', () => {
  it('stops waiting for an unanswered compaction as soon as its signal aborts', async () => {
    const controller = new AbortController()
    const compacting = requestAcpCompaction({
      compactRequest: KIRO_COMPACT_REQUEST,
      ...neverAnswers(),
      sessionId: SESSION,
      initialized: INITIALIZED,
      signal: controller.signal
    })
    controller.abort()
    // The abort's own reason, so the turn settles as a cancellation rather than a failure.
    await expect(compacting).rejects.toBe(controller.signal.reason)
  })

  it('reports the agent declining to compact as a failure', async () => {
    await expect(
      requestAcpCompaction({
        compactRequest: KIRO_COMPACT_REQUEST,
        connection: { requestExtension: () => Promise.resolve({ success: false }) },
        sessionId: SESSION,
        initialized: INITIALIZED,
        signal: new AbortController().signal
      })
    ).rejects.toThrow('Kiro did not compact this chat')
  })

  it('refuses to compact on an engine that advertises no compaction method', async () => {
    await expect(
      requestAcpCompaction({
        compactRequest: KIRO_COMPACT_REQUEST,
        ...neverAnswers(),
        sessionId: SESSION,
        initialized: { protocolVersion: 1, agentCapabilities: { _meta: { kiro: {} } } },
        signal: new AbortController().signal
      })
    ).rejects.toThrow('This Kiro release cannot compact a chat')
  })
})
