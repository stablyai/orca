import { describe, expect, it } from 'vitest'
import { RuntimeClientError } from '../runtime/connection/types'
import { withCliAgentLaunchRecovery } from './agent-launch-recovery'

type Recovery = Parameters<typeof withCliAgentLaunchRecovery>[1]

function recoveryData(error: unknown): { recoveryCommand?: string[] } {
  if (!(error instanceof RuntimeClientError)) {
    throw new Error('expected a RuntimeClientError')
  }
  return JSON.parse(JSON.stringify(error.data ?? {}))
}

describe('withCliAgentLaunchRecovery recoveryCommand', () => {
  it('keeps an empty-string argument in the recovery command', async () => {
    const recovery: Recovery = {
      operationId: 'op_1',
      replayed: false,
      rawArgs: ['launch', '--agent', 'claude', '--comment', '', '--json'],
      params: {}
    }
    const error = await withCliAgentLaunchRecovery(
      Promise.reject(new RuntimeClientError('transport_unavailable', 'connection lost')),
      recovery
    ).catch((caught: unknown) => caught)
    expect(recoveryData(error).recoveryCommand).toEqual([
      'orca',
      'launch',
      '--agent',
      'claude',
      '--comment',
      '',
      '--json',
      '--retry-launch',
      'op_1'
    ])
  })

  it('still drops the original --retry-launch value from the recovery command', async () => {
    const recovery: Recovery = {
      operationId: 'op_1',
      replayed: false,
      rawArgs: ['launch', '--agent', 'claude', '--retry-launch', 'op_0'],
      params: {}
    }
    const error = await withCliAgentLaunchRecovery(
      Promise.reject(new RuntimeClientError('transport_unavailable', 'connection lost')),
      recovery
    ).catch((caught: unknown) => caught)
    expect(recoveryData(error).recoveryCommand).toEqual([
      'orca',
      'launch',
      '--agent',
      'claude',
      '--retry-launch',
      'op_1'
    ])
  })
})
