import { afterEach, expect, it, vi } from 'vitest'
import type { HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError, RuntimeRpcFailureError } from '../runtime/connection/types'
import { driveHostSignIn, type HostSignInFlow } from './host-sign-in-driver'

afterEach(() => {
  vi.restoreAllMocks()
})

type Answer = { result: HostSignInFlow }
const verifying: HostSignInFlow = { flowId: 'flow', revision: 4, phase: 'verifying' }

/** Follows a sign-in the host already took past agy's login, and presses Ctrl+C while a wait at the
 *  CLI's revision is out. The host refuses to cancel such a flow; a wait for an older revision
 *  answers with `outcome`. */
async function interruptAfterSignIn(outcome: () => Promise<Answer>) {
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
  const following: PromiseWithResolvers<Answer>[] = []
  const call = vi.fn(async (method: string, params: { afterRevision?: number }) => {
    if (method === 'cancel') {
      throw new RuntimeRpcFailureError({
        id: 'cancel',
        ok: false,
        error: {
          code: 'runtime_error',
          message: 'This sign-in is no longer active in this client.'
        }
      })
    }
    if ((params.afterRevision ?? 0) < verifying.revision) {
      return outcome()
    }
    const answer = Promise.withResolvers<Answer>()
    following.push(answer)
    return answer.promise
  })
  let interrupt = (): void => {}
  const driven = driveHostSignIn(
    {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the driver only calls client.call.
      client: { call } as unknown as HandlerContext['client'],
      flags: new Map(),
      cwd: '/',
      json: false
    },
    {
      flow: verifying,
      methods: { wait: 'wait', cancel: 'cancel' },
      interrupts: (onInterrupt) => {
        interrupt = () => onInterrupt('SIGINT')
        return () => {}
      },
      onWaiting: async () => {},
      interrupted: { finished: 'finished', unconfirmed: 'unconfirmed' }
    }
  )
  await vi.waitFor(() => expect(following).toHaveLength(1))
  interrupt()
  return { driven, following }
}

it('asks the host nothing more after Ctrl+C, though the host still answers verifying', async () => {
  // The host is still saving the account, so how the sign-in ended isn't known before the CLI gives up.
  const { driven, following } = await interruptAfterSignIn(async () => {
    throw new RuntimeClientError('runtime_timeout', 'The host did not answer in time.')
  })
  await expect(driven).rejects.toThrow('unconfirmed')

  following[0]!.resolve({ result: verifying })
  await new Promise((resolve) => setImmediate(resolve))
  expect(following).toHaveLength(1)
})

it('says the sign-in had finished when Ctrl+C comes after the host signed in', async () => {
  const { driven } = await interruptAfterSignIn(async () => ({
    result: { flowId: 'flow', revision: 5, phase: 'signedIn' }
  }))
  await expect(driven).rejects.toThrow('finished')
})

it("keeps a failed sign-in's reason when Ctrl+C comes after it failed", async () => {
  const { driven } = await interruptAfterSignIn(async () => ({
    result: {
      flowId: 'flow',
      revision: 5,
      phase: 'failed',
      error: 'Google wants the account verified.'
    }
  }))
  await expect(driven).rejects.toThrow('Google wants the account verified.')
})
