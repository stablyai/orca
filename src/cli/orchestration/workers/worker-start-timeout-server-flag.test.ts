import { describe, expect, it } from 'vitest'
import type { RuntimeClient } from '../../runtime/client'
import { RuntimeClientError } from '../../runtime/connection/types'
import { resolveOrchestrationCliExecutable } from '../recovery/orchestration-recovery-command'
import { reconcileWorkerStartTimeout } from './worker-start-timeout'

const PENDING = {
  requestId: 'request_1',
  method: 'orchestration.workerStart',
  state: 'pending',
  receipt: { accepted: { dispatchId: 'dispatch:1' } }
}

function clientAnswering(
  answer: (on: string | undefined) => unknown
): Pick<RuntimeClient, 'call' | 'environmentSelector' | 'isRemote'> {
  const client = {
    isRemote: false,
    environmentSelector: null,
    call: async (_method: string, params: { on?: string }) => ({
      id: 'request',
      ok: true,
      result: answer(params.on),
      _meta: { runtimeId: 'local' }
    })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the timeout recovery only reads isRemote, environmentSelector and the requestShow reply.
  return client as unknown as Pick<RuntimeClient, 'call' | 'environmentSelector' | 'isRemote'>
}

function queryCommandOf(error: RuntimeClientError): string[] | undefined {
  const data = error.data
  if (!data || typeof data !== 'object' || !('recovery' in data)) {
    return undefined
  }
  const recovery = data.recovery
  if (!recovery || typeof recovery !== 'object' || !('queryCommand' in recovery)) {
    return undefined
  }
  return Array.isArray(recovery.queryCommand) &&
    recovery.queryCommand.every((arg): arg is string => typeof arg === 'string')
    ? recovery.queryCommand
    : undefined
}

async function recoveryQueryCommand(
  flags?: ReadonlyMap<string, string | boolean>,
  answer: (on: string | undefined) => unknown = () => PENDING
): Promise<string[] | undefined> {
  const error = new RuntimeClientError('runtime_timeout', 'Timed out.', {
    orchestrationRequestId: 'request_1'
  })
  const recovered = await reconcileWorkerStartTimeout(
    clientAnswering(answer),
    flags ?? new Map(),
    error
  ).catch((caught: unknown) => caught)
  if (!(recovered instanceof RuntimeClientError)) {
    throw new Error('expected a recovery error')
  }
  return queryCommandOf(recovered)
}

describe('worker-start timeout recovery target', () => {
  it('keeps an explicit local pin on the worker-show follow-up', async () => {
    expect(await recoveryQueryCommand(new Map([['environment', 'Local']]))).toEqual([
      resolveOrchestrationCliExecutable(),
      'orchestration',
      'worker-show',
      '--dispatch',
      'dispatch:1',
      '--environment',
      'local',
      '--json'
    ])
  })

  it('leaves the follow-up unpinned when the command chose no server', async () => {
    expect(await recoveryQueryCommand()).toEqual([
      resolveOrchestrationCliExecutable(),
      'orchestration',
      'worker-show',
      '--dispatch',
      'dispatch:1',
      '--json'
    ])
  })

  it('asks the paired server about a forwarded start this Orca holds no receipt for', async () => {
    const query = await recoveryQueryCommand(new Map([['on', 'devbox']]), (on) =>
      on === 'devbox' ? PENDING : { requestId: 'request_1', state: 'absent' }
    )

    expect(query?.slice(1)).toEqual([
      'orchestration',
      'request-show',
      '--request',
      'request_1',
      '--on',
      'devbox',
      '--environment',
      'local',
      '--json'
    ])
  })

  it.each([
    ['leaves a completed start only the paired server reports unconfirmed', 'devbox', undefined],
    ['returns a completed start this Orca recorded', undefined, 'dispatch:1']
  ])('%s', async (_case, holder, dispatchId) => {
    const receipt = { dispatchId: 'dispatch:1', taskId: 'task_1', state: 'ready' }
    const recovered = await reconcileWorkerStartTimeout(
      clientAnswering((on) =>
        on === holder
          ? { ...PENDING, state: 'completed', receipt }
          : { requestId: 'request_1', state: 'absent' }
      ),
      new Map([['on', 'devbox']]),
      new RuntimeClientError('runtime_timeout', 'Timed out.', {
        orchestrationRequestId: 'request_1'
      })
    )

    expect(recovered?.result.dispatchId).toBe(dispatchId)
  })
})
