import { expect, it, vi } from 'vitest'
import {
  readAntigravityChatSignIn,
  startAntigravityChatSignIn
} from './antigravity-chat-sign-in-status'

const callMock = vi.hoisted(() => vi.fn())
vi.mock('./runtime-antigravity-accounts-client', () => ({
  callAntigravityChatSignIn: callMock,
  subscribeAntigravityChatSignIn: vi.fn()
}))

it('does not carry signInAgain from a settled attempt into a fresh sign-in', async () => {
  const owner = { kind: 'local' } as const
  callMock.mockResolvedValueOnce({
    result: {
      flowId: 'signed-in-again',
      status: {
        revision: 1,
        auth: 'signedIn',
        flow: { flowId: 'signed-in-again', phase: 'signedIn', intent: 'changeAccount' }
      }
    },
    _meta: { runtimeId: 'rt-1' }
  })
  await startAntigravityChatSignIn(owner, 'changeAccount', { signInAgain: true })
  expect(callMock).toHaveBeenLastCalledWith(owner, 'Start', {
    intent: 'changeAccount',
    signInAgain: true
  })
  expect(readAntigravityChatSignIn(owner).flow?.phase).toBe('signedIn')

  callMock.mockRejectedValueOnce(new Error('offline'))
  await startAntigravityChatSignIn(owner, 'signIn')
  expect(callMock).toHaveBeenLastCalledWith(owner, 'Start', { intent: 'signIn' })
})
