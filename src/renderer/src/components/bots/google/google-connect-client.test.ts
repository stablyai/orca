// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import {
  connectGoogle,
  finishGoogleSignInWithAddress,
  GoogleSignInFailedError,
  openGoogleSignInAgain
} from './google-connect-client'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: vi.fn() }))
vi.mock('@/runtime/rpc/compatibility/runtime-capability-proof', () => ({
  runtimeEnvironmentSupportsCapability: async () => true
}))
vi.mock('@/lib/bot-host-page', () => ({ openOnServer: vi.fn(() => true) }))

import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { openOnServer } from '@/lib/bot-host-page'

afterEach(() => vi.unstubAllGlobals())

it('opens and reopens paired Google sign-in in the regular browser and finishes by paste', async () => {
  const target = { kind: 'environment', environmentId: 'server' } as const
  const authorizeUrl = 'https://accounts.google.com/o/oauth2/v2/auth?state=fixture'
  const redirectUri = 'http://127.0.0.1:41234/google/callback'
  const address = `${redirectUri}?code=fixture&state=fixture`
  const account = { email: 'owner@example.test' }
  const prompt = { authorizeUrl, redirectUri, expiresAt: 1, browserOpened: false }
  const openUrl = vi.fn()
  const finished = Promise.withResolvers<unknown>()
  vi.stubGlobal('api', { shell: { openUrl } })
  vi.mocked(callRuntimeRpc).mockImplementation(async (_target, method) => {
    switch (method) {
      case 'google.signIn.start':
        return { flowId: 'flow', revision: 1, phase: 'waiting', prompt }
      case 'google.finishSignIn':
        finished.resolve({ flowId: 'flow', revision: 2, phase: 'signedIn', account })
        return finished.promise
      case 'google.signIn.wait':
        return finished.promise
      case 'google.status':
        return {}
      default:
        throw new Error(`Unexpected method ${method}`)
    }
  })

  const prompted = Promise.withResolvers<{ way: string }>()
  const signIn = connectGoogle(target, { services: ['gmail'] }, (_prompt, way) =>
    prompted.resolve({ way })
  )
  const { way } = await prompted.promise
  openGoogleSignInAgain(authorizeUrl)
  await finishGoogleSignInWithAddress(address)

  expect(await signIn).toEqual(account)
  expect(way).toBe('paste')
  expect(openOnServer).not.toHaveBeenCalled()
  expect(openUrl.mock.calls).toEqual([[authorizeUrl], [authorizeUrl]])
  expect(callRuntimeRpc).toHaveBeenCalledWith(target, 'google.finishSignIn', {
    flowId: 'flow',
    address
  })
})

it('rejects a failed sign-in with the host English and its HOST_COPY code', async () => {
  const target = { kind: 'environment', environmentId: 'server' } as const
  const english = 'The Google sign-in expired. Start again in Orca.'
  vi.mocked(callRuntimeRpc).mockImplementation(async (_target, method) => {
    switch (method) {
      case 'google.signIn.start':
        return {
          flowId: 'flow',
          revision: 1,
          phase: 'failed',
          error: english,
          errorCode: 'googleSignInExpired'
        }
      case 'google.status':
        return {}
      default:
        throw new Error(`Unexpected method ${method}`)
    }
  })
  const failure = await connectGoogle(target, { services: ['gmail'] }, () => {}).catch(
    (error: unknown) => error
  )
  expect(failure).toBeInstanceOf(GoogleSignInFailedError)
  expect(failure).toMatchObject({ message: english, errorCode: 'googleSignInExpired' })
})
