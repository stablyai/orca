import { mkdtempSync } from 'node:fs'
import { createConnection, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { antigravityChatSignIn } from '../../../antigravity/antigravity-chat-account'
import {
  cancelAntigravityChatSignIn,
  startAntigravityChatSignIn
} from '../../../antigravity/antigravity-chat-sign-in'
import { OrcaRuntimeService } from '../../orca-runtime'
import { LOCAL_CLI_RPC_CALLER, rpcCallerOperationKey } from '../callers/rpc-caller-identity'
import { RpcDispatcher } from '../dispatcher'
import { ANTIGRAVITY_ACCOUNT_METHODS } from '../methods/accounts/antigravity-accounts'
import { OrcaRuntimeRpcServer } from './runtime-rpc'
import { readRuntimeMetadata } from './runtime-metadata'

it('lets go of an Antigravity sign-in wait as soon as its CLI leaves the socket', async () => {
  const owner = rpcCallerOperationKey(LOCAL_CLI_RPC_CALLER)
  // agy never launches, so the flow stays starting until it is cancelled.
  const { flowId } = startAntigravityChatSignIn(
    {
      agy: (signal) =>
        new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))),
      signedIn: vi.fn()
    },
    owner,
    'changeAccount'
  )
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-agy-sign-in-wait-'))
  const server = new OrcaRuntimeRpcServer({
    runtime: new OrcaRuntimeService(),
    methods: ANTIGRAVITY_ACCOUNT_METHODS,
    userDataPath
  })
  await server.start()
  const dispatch = vi.spyOn(RpcDispatcher.prototype, 'dispatch')
  try {
    const { authToken, transports } = readRuntimeMetadata(userDataPath)!
    const request = {
      id: 'wait',
      authToken,
      method: 'accounts.antigravityChatSignInWait',
      params: { flowId, afterRevision: antigravityChatSignIn.get().revision }
    }
    const cli: Socket = createConnection(transports[0]!.endpoint, () => {
      cli.write(`${JSON.stringify(request)}\n`)
    })
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledOnce())
    cli.destroy()
    // Left alone, the host answers an unchanged flow after 20 s.
    const outcome = await Promise.race([
      dispatch.mock.results[0]!.value.then(() => 'let go'),
      new Promise((resolve) => setTimeout(resolve, 10_000, 'still waiting'))
    ])
    expect(outcome).toBe('let go')
  } finally {
    dispatch.mockRestore()
    await cancelAntigravityChatSignIn(owner, flowId)
    await server.stop()
  }
})
