import { afterEach, expect, it, vi } from 'vitest'
import type { HandlerContext } from '../dispatch/dispatch'
import { driveHostSignIn, type HostSignInFlow } from './host-sign-in-driver'

afterEach(() => {
  vi.restoreAllMocks()
})

it('asks the host nothing more after Ctrl+C, though the host still answers verifying', async () => {
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
  const waits: PromiseWithResolvers<{ result: HostSignInFlow }>[] = []
  const call = vi.fn(async (method: string) => {
    if (method === 'wait') {
      const answer = Promise.withResolvers<{ result: HostSignInFlow }>()
      waits.push(answer)
      return answer.promise
    }
    // A flow that reached signedIn and is still saving can no longer be cancelled.
    throw new Error('This sign-in is no longer active in this client.')
  })
  let interrupt = (): void => {}
  const verifying: HostSignInFlow = { flowId: 'flow', revision: 4, phase: 'verifying' }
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
  await vi.waitFor(() => expect(waits).toHaveLength(1))
  interrupt()
  await expect(driven).rejects.toThrow('unconfirmed')

  waits[0]!.resolve({ result: verifying })
  await new Promise((resolve) => setImmediate(resolve))
  expect(waits).toHaveLength(1)
})
