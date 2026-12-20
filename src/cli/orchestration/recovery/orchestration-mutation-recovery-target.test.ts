import { describe, expect, it } from 'vitest'
import { orchestrationMutationRecoveryError } from './orchestration-mutation-recovery'
import { RuntimeClientError } from '../../runtime/connection/types'
import { parseArgs } from '../../arguments/args'

const SEND = ['orca', 'orchestration', 'send', '--type', 'worker_done', '--subject', 'done']

function recover(originalCommand: string[]) {
  const error = orchestrationMutationRecoveryError(
    new RuntimeClientError('runtime_timeout', 'Timed out.', {
      orchestrationRequestId: 'request_1',
      originalCommand
    }),
    { flags: parseArgs(originalCommand.slice(1)).flags }
  )
  if (!(error instanceof RuntimeClientError)) {
    throw new Error('expected a recovery error')
  }
  return error
}

describe('recovery guidance inspects the Orca the command chose', () => {
  it.each([
    ['a named environment', ['--environment', 'devbox'], ['--environment', 'devbox']],
    ['an explicit local route', ['--environment', 'local'], ['--environment', 'local']],
    ['an inline environment', ['--environment=devbox'], ['--environment', 'devbox']],
    ['an outer send via a paired server', ['--on', 'devbox'], ['--environment', 'local']]
  ])('keeps %s in the inspect and retry command', (_case, selection, queryTarget) => {
    const command = [...SEND.slice(0, 3), ...selection, ...SEND.slice(3)]

    const { data } = recover(command)

    expect(data).toMatchObject({
      recovery: {
        queryCommand: [
          'orca',
          'orchestration',
          'request-show',
          '--request',
          'request_1',
          ...queryTarget,
          '--json'
        ],
        retryCommand: [...command, '--retry-request', 'request_1']
      }
    })
  })

  it('targets the paired server in the recovery query for a timed-out worker-start --on without synthesizing server error metadata', () => {
    const command = ['orca', 'orchestration', 'worker-start', '--on', 'devbox', '--spec', 'work']

    const { data } = recover(command)

    expect(data).not.toHaveProperty('server')
    expect(data).toMatchObject({
      recovery: {
        queryCommand: [
          'orca',
          'orchestration',
          'request-show',
          '--request',
          'request_1',
          '--environment',
          'local',
          '--on',
          'devbox',
          '--json'
        ],
        retryCommand: [...command, '--retry-request', 'request_1']
      }
    })
  })

  it.each([
    ['an unsent worker-start --on', ['--on', 'devbox'], { unsent: true }],
    ['a locally refused worker-start --on --item', ['--on', 'devbox', '--item', '7'], {}],
    [
      'a locally refused worker-start --on --terminal',
      ['--on', 'devbox', '--terminal', 'term_1'],
      {}
    ]
  ])('keeps %s on the local Orca without forwarding request-show', (_case, extraFlags, opts) => {
    const command = ['orca', 'orchestration', 'worker-start', ...extraFlags, '--spec', 'work']
    const error = orchestrationMutationRecoveryError(
      new RuntimeClientError('runtime_timeout', 'Timed out.', {
        orchestrationRequestId: 'request_1',
        originalCommand: command
      }),
      { ...opts, flags: parseArgs(command.slice(1)).flags }
    )
    if (!(error instanceof RuntimeClientError)) {
      throw new Error('expected a recovery error')
    }

    expect(error.data).not.toHaveProperty('server')
    expect(error.data).toMatchObject({
      recovery: {
        queryCommand: [
          'orca',
          'orchestration',
          'request-show',
          '--request',
          'request_1',
          '--environment',
          'local',
          '--json'
        ]
      }
    })
  })

  it('names no target when the command chose none', () => {
    expect(recover(SEND).data).toMatchObject({
      recovery: {
        queryCommand: ['orca', 'orchestration', 'request-show', '--request', 'request_1', '--json']
      }
    })
  })

  it('withholds a default-target query when a pairing code chose the Orca, and never repeats the code', () => {
    const error = recover([...SEND, '--pairing-code=private-code'])

    expect(error.data).toMatchObject({
      recovery: { recoveryBlocked: true, disposition: 'outcome_unknown' }
    })
    expect(error.data).not.toHaveProperty('recovery.queryCommand')
    expect(error.message).toContain('with the same --pairing-code this command used')
    expect(error.message).toContain('request-show --request request_1')
    expect(JSON.stringify(error)).not.toContain('private-code')
  })
})
