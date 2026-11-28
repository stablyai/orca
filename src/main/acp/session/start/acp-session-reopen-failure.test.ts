import { describe, expect, it } from 'vitest'
import {
  AcpAuthRequiredError,
  AcpRequestTimeoutError,
  AcpRpcError
} from '../../transport/acp-errors'
import { acpReopenTakeover } from './acp-session-reopen-failure'

const resume = {
  sessionId: 'session-1',
  key: 'chat-1',
  mayBeUnsaved: () => Promise.resolve(false),
  lossKeys: ['chat-1']
}

const start = { over: false, now: 1_000, warn: () => undefined }

describe('acpReopenTakeover', () => {
  it('rethrows a provider request timeout instead of replacing the saved conversation', async () => {
    await expect(
      acpReopenTakeover(new AcpRequestTimeoutError('session/open', 60_000), resume, start)
    ).rejects.toThrow('timed out')
  })

  it('rethrows an auth-required error', async () => {
    await expect(
      acpReopenTakeover(new AcpAuthRequiredError('sign in'), resume, start)
    ).rejects.toThrow('sign in')
  })

  it('replaces on a plain refusal', async () => {
    const result = await acpReopenTakeover(new AcpRpcError(-32001, 'refused'), resume, start)
    expect(result).toEqual({
      replaces: { key: 'chat-1', reason: 'restore-failed', replacedAt: 1_000 }
    })
  })
})
