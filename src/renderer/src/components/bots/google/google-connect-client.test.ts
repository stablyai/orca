import { expect, it, vi } from 'vitest'
import type { GoogleSignInStatus } from '#shared/google/google-connect-types'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { cancelGoogleSignIn, connectGoogle } from './google-connect-client'

const started = Promise.withResolvers<void>()
const startReply = Promise.withResolvers<GoogleSignInStatus>()
let active: { flowId: string; email: string } | null = null

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  async callRuntimeRpc(
    target: RuntimeClientTarget,
    method: string,
    params: { account?: string; flowId?: string }
  ) {
    if (target.kind !== 'local') {
      throw new Error('Wrong host')
    }
    if (method === 'google.status') {
      return { client: null, accounts: [], bots: [] }
    }
    if (method === 'google.signIn.start' && params.account) {
      if (active) {
        throw new Error('Host busy')
      }
      if (params.account === 'first@example.com') {
        active = { flowId: 'flow-1', email: params.account }
        started.resolve()
        return startReply.promise
      }
      active = { flowId: 'flow-2', email: params.account }
      return { flowId: active.flowId, revision: 1, phase: 'starting' }
    }
    if (!active || params.flowId !== active.flowId) {
      throw new Error('Unknown sign-in')
    }
    const { flowId, email } = active
    if (method === 'google.signIn.cancel') {
      active = null
      return { flowId, revision: 2, phase: 'cancelled' }
    }
    if (method === 'google.signIn.wait' && flowId === 'flow-2') {
      active = null
      return {
        flowId,
        revision: 2,
        phase: 'signedIn',
        account: { email, status: 'connected', services: [], connectedAt: 123 }
      }
    }
    throw new Error(`Unexpected RPC: ${method}`)
  }
}))

it('releases the host when cancelled during start so another account can sign in', async () => {
  const target: RuntimeClientTarget = { kind: 'local' }
  const first = connectGoogle(
    target,
    { account: 'first@example.com', services: ['gmail'] },
    () => {}
  )
  await started.promise
  await cancelGoogleSignIn()
  startReply.resolve({ flowId: 'flow-1', revision: 1, phase: 'starting' })
  await expect(first).rejects.toBeInstanceOf(Error)

  const next = connectGoogle(
    target,
    { account: 'next@example.com', services: ['calendar'] },
    () => {}
  )
  await expect(next).resolves.toMatchObject({ email: 'next@example.com', status: 'connected' })
})
