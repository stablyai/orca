// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import {
  cancelGoogleSignIn,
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
  vi.mocked(callRuntimeRpc).mockImplementation(async (_target, method: string) => {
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
  vi.mocked(callRuntimeRpc).mockImplementation(async (_target, method: string) => {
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

it('relays remote Google OAuth through desktop oauthLoopback without paste', async () => {
  const target = { kind: 'environment', environmentId: 'server' } as const
  const authorizeUrl = 'https://accounts.google.com/o/oauth2/v2/auth?state=s-relay'
  const redirectUri = 'http://127.0.0.1:45123/google/callback'
  const callbackUrl = `${redirectUri}?code=auth-code&state=s-relay`
  const account = { email: 'owner@example.test' }
  const openUrl = vi.fn()
  const waitResult = Promise.withResolvers<unknown>()
  const finished = Promise.withResolvers<unknown>()
  const oauthLoopback = {
    open: vi.fn().mockResolvedValue({ listenerId: 'L-google', port: 45123 }),
    arm: vi.fn().mockResolvedValue(true),
    wait: vi.fn().mockReturnValue(waitResult.promise),
    finish: vi.fn().mockResolvedValue(undefined),
    cancel: vi.fn().mockResolvedValue(undefined)
  }
  vi.stubGlobal('api', { shell: { openUrl }, oauthLoopback })
  vi.mocked(callRuntimeRpc).mockImplementation(async (_target, method: string, params) => {
    switch (method) {
      case 'google.signIn.start':
        expect(params).toEqual({ services: ['gmail'], callerLoopbackPort: 45123 })
        return {
          flowId: 'flow-relay',
          revision: 1,
          phase: 'waiting',
          prompt: {
            authorizeUrl,
            redirectUri,
            expiresAt: 1_700_000_000_000,
            browserOpened: false
          }
        }
      case 'google.finishSignIn':
        finished.resolve({ flowId: 'flow-relay', revision: 2, phase: 'signedIn', account })
        return { flowId: 'flow-relay', revision: 2, phase: 'verifying' }
      case 'google.signIn.wait':
        return finished.promise
      case 'google.status':
        return {}
      default:
        throw new Error(`Unexpected method ${method}`)
    }
  })

  const ways: string[] = []
  const prompted = Promise.withResolvers<void>()
  const signIn = connectGoogle(target, { services: ['gmail'] }, (_prompt, way) => {
    ways.push(way)
    prompted.resolve()
  })
  await prompted.promise

  expect(ways).toEqual(['browser'])
  expect(oauthLoopback.open).toHaveBeenCalledWith(
    expect.objectContaining({
      host: '127.0.0.1',
      port: 0,
      path: '/google/callback',
      requireState: true
    })
  )
  expect(oauthLoopback.arm).toHaveBeenCalledWith({
    listenerId: 'L-google',
    expectedState: 's-relay'
  })
  expect(openUrl).toHaveBeenCalledWith(authorizeUrl)

  waitResult.resolve({ status: 'received', query: '?code=auth-code&state=s-relay', callbackUrl })
  expect(await signIn).toEqual(account)
  expect(callRuntimeRpc).toHaveBeenCalledWith(target, 'google.finishSignIn', {
    flowId: 'flow-relay',
    address: callbackUrl
  })
  await vi.waitFor(() => {
    expect(oauthLoopback.finish).toHaveBeenCalledWith({
      listenerId: 'L-google',
      outcome: { ok: true }
    })
  })
})

it('falls back to paste when the remote Google loopback listener ends early', async () => {
  const target = { kind: 'environment', environmentId: 'server' } as const
  const authorizeUrl = 'https://accounts.google.com/o/oauth2/v2/auth?state=s-drop'
  const redirectUri = 'http://127.0.0.1:45124/google/callback'
  const address = `${redirectUri}?code=manual&state=s-drop`
  const account = { email: 'owner@example.test' }
  const openUrl = vi.fn()
  const waitResult = Promise.withResolvers<unknown>()
  const finished = Promise.withResolvers<unknown>()
  const oauthLoopback = {
    open: vi.fn().mockResolvedValue({ listenerId: 'L-drop', port: 45124 }),
    arm: vi.fn().mockResolvedValue(true),
    wait: vi.fn().mockReturnValue(waitResult.promise),
    finish: vi.fn().mockResolvedValue(undefined),
    cancel: vi.fn().mockResolvedValue(undefined)
  }
  vi.stubGlobal('api', { shell: { openUrl }, oauthLoopback })
  vi.mocked(callRuntimeRpc).mockImplementation(async (_target, method: string) => {
    switch (method) {
      case 'google.signIn.start':
        return {
          flowId: 'flow-drop',
          revision: 1,
          phase: 'waiting',
          prompt: {
            authorizeUrl,
            redirectUri,
            expiresAt: 1_700_000_000_000,
            browserOpened: false
          }
        }
      case 'google.finishSignIn':
        finished.resolve({ flowId: 'flow-drop', revision: 2, phase: 'signedIn', account })
        return { flowId: 'flow-drop', revision: 2, phase: 'verifying' }
      case 'google.signIn.wait':
        return finished.promise
      case 'google.status':
        return {}
      default:
        throw new Error(`Unexpected method ${method}`)
    }
  })

  const ways: string[] = []
  const signIn = connectGoogle(target, { services: ['gmail'] }, (_prompt, way) => ways.push(way))
  await vi.waitFor(() => expect(ways).toEqual(['browser']))

  waitResult.resolve({ status: 'ended' })
  await vi.waitFor(() => expect(ways).toEqual(['browser', 'paste']))

  await finishGoogleSignInWithAddress(address)
  expect(await signIn).toEqual(account)
})

it('falls back to paste without cancelling when remote google.finishSignIn fails once', async () => {
  const target = { kind: 'environment', environmentId: 'server' } as const
  const authorizeUrl = 'https://accounts.google.com/o/oauth2/v2/auth?state=s-retry'
  const redirectUri = 'http://127.0.0.1:45125/google/callback'
  const callbackUrl = `${redirectUri}?code=retry&state=s-retry`
  const account = { email: 'owner@example.test' }
  const openUrl = vi.fn()
  const waitResult = Promise.withResolvers<unknown>()
  const finished = Promise.withResolvers<unknown>()
  let finishCalls = 0
  const oauthLoopback = {
    open: vi.fn().mockResolvedValue({ listenerId: 'L-retry', port: 45125 }),
    arm: vi.fn().mockResolvedValue(true),
    wait: vi.fn().mockReturnValue(waitResult.promise),
    finish: vi.fn().mockResolvedValue(undefined),
    cancel: vi.fn().mockResolvedValue(undefined)
  }
  vi.stubGlobal('api', { shell: { openUrl }, oauthLoopback })
  vi.mocked(callRuntimeRpc).mockImplementation(async (_target, method: string) => {
    switch (method) {
      case 'google.signIn.start':
        return {
          flowId: 'flow-retry',
          revision: 1,
          phase: 'waiting',
          prompt: {
            authorizeUrl,
            redirectUri,
            expiresAt: 1_700_000_000_000,
            browserOpened: false
          }
        }
      case 'google.finishSignIn':
        if (++finishCalls === 1) {
          throw new Error('Temporary disconnect')
        }
        finished.resolve({ flowId: 'flow-retry', revision: 2, phase: 'signedIn', account })
        return { flowId: 'flow-retry', revision: 2, phase: 'verifying' }
      case 'google.signIn.wait':
        return finished.promise
      case 'google.status':
        return {}
      default:
        throw new Error(`Unexpected method ${method}`)
    }
  })

  const ways: string[] = []
  const signIn = connectGoogle(target, { services: ['gmail'] }, (_prompt, way) => ways.push(way))
  await vi.waitFor(() => expect(ways).toEqual(['browser']))

  waitResult.resolve({ status: 'received', query: '?code=retry&state=s-retry', callbackUrl })
  await vi.waitFor(() => expect(ways).toEqual(['browser', 'paste']))
  expect(callRuntimeRpc).not.toHaveBeenCalledWith(target, 'google.signIn.cancel', expect.anything())

  await finishGoogleSignInWithAddress(callbackUrl)
  expect(await signIn).toEqual(account)
})

it('does not open desktop oauthLoopback for local Google sign-in', async () => {
  const target = { kind: 'local' } as const
  const authorizeUrl = 'https://accounts.google.com/o/oauth2/v2/auth?state=s-local'
  const redirectUri = 'http://127.0.0.1:45126/google/callback'
  const account = { email: 'owner@example.test' }
  const openUrl = vi.fn()
  const oauthLoopback = {
    open: vi.fn(),
    arm: vi.fn(),
    wait: vi.fn(),
    finish: vi.fn(),
    cancel: vi.fn()
  }
  vi.stubGlobal('api', { shell: { openUrl }, oauthLoopback })
  vi.mocked(callRuntimeRpc).mockImplementation(async (_target, method: string, params) => {
    switch (method) {
      case 'google.signIn.start':
        expect(params).toEqual({ services: ['gmail'] })
        return {
          flowId: 'flow-local',
          revision: 1,
          phase: 'waiting',
          prompt: {
            authorizeUrl,
            redirectUri,
            expiresAt: 1_700_000_000_000,
            browserOpened: true
          }
        }
      case 'google.signIn.wait':
        return { flowId: 'flow-local', revision: 2, phase: 'signedIn', account }
      case 'google.status':
        return {}
      default:
        throw new Error(`Unexpected method ${method}`)
    }
  })

  const ways: string[] = []
  expect(
    await connectGoogle(target, { services: ['gmail'] }, (_prompt, way) => ways.push(way))
  ).toEqual(account)
  expect(ways).toEqual(['browser'])
  expect(oauthLoopback.open).not.toHaveBeenCalled()
})

it('does not publish a prompt or open the browser when cancelled while arming remote loopback', async () => {
  const target = { kind: 'environment', environmentId: 'server' } as const
  const authorizeUrl = 'https://accounts.google.com/o/oauth2/v2/auth?state=s-cancel-arm'
  const redirectUri = 'http://127.0.0.1:45126/google/callback'
  const openUrl = vi.fn()
  const armGate = Promise.withResolvers<boolean>()
  const oauthLoopback = {
    open: vi.fn().mockResolvedValue({ listenerId: 'L-cancel-arm', port: 45126 }),
    arm: vi.fn().mockReturnValue(armGate.promise),
    wait: vi.fn(),
    finish: vi.fn().mockResolvedValue(undefined),
    cancel: vi.fn().mockResolvedValue(undefined)
  }
  vi.stubGlobal('api', { shell: { openUrl }, oauthLoopback })
  vi.mocked(callRuntimeRpc).mockImplementation(async (_target, method: string) => {
    switch (method) {
      case 'google.signIn.start':
        return {
          flowId: 'flow-cancel-arm',
          revision: 1,
          phase: 'waiting',
          prompt: {
            authorizeUrl,
            redirectUri,
            expiresAt: 1_700_000_000_000,
            browserOpened: false
          }
        }
      case 'google.signIn.cancel':
      case 'google.status':
        return {}
      default:
        throw new Error(`Unexpected method ${method}`)
    }
  })

  const onPrompt = vi.fn()
  const signIn = connectGoogle(target, { services: ['gmail'] }, onPrompt)
  await vi.waitFor(() => expect(oauthLoopback.arm).toHaveBeenCalledTimes(1))

  cancelGoogleSignIn()
  armGate.resolve(true)

  await expect(signIn).rejects.toThrow()
  expect(onPrompt).not.toHaveBeenCalled()
  expect(openUrl).not.toHaveBeenCalled()
  expect(oauthLoopback.cancel).toHaveBeenCalledWith({ listenerId: 'L-cancel-arm' })
})
