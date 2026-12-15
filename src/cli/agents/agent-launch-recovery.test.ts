import { afterEach, describe, expect, it, vi } from 'vitest'
import { RuntimeClientError } from '../runtime/connection/types'
import { withCliAgentLaunchRecovery } from './agent-launch-recovery'

function recoveryCommandOf(error: unknown): string[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: launch failures always carry the recoveryCommand array or omit it.
  const data = (error instanceof RuntimeClientError ? error.data : undefined) as
    | { recoveryCommand?: string[] }
    | undefined
  return data?.recoveryCommand ?? []
}

describe('cli agent launch recovery command', () => {
  afterEach(() => vi.restoreAllMocks())

  async function recoverWith(rawArgs: readonly string[]): Promise<unknown> {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const launch = Promise.reject(new Error('launch timeout'))
    try {
      await withCliAgentLaunchRecovery(launch, {
        rawArgs,
        operationId: 'op-1',
        params: {}
      })
    } catch (error) {
      return error
    }
    throw new Error('expected launch to fail')
  }

  it('keeps blank string arguments in the recovery command', async () => {
    const error = await recoverWith([
      'worktree',
      'create',
      '--name',
      'demo',
      '--comment',
      '',
      '--json'
    ])
    const command = recoveryCommandOf(error)
    expect(command).toContain('--comment')
    expect(command).toContain('')
    expect(command.filter((arg) => arg === '--comment')).toHaveLength(1)
  })

  it('still strips old retry-launch flags from the recovery command', async () => {
    const error = await recoverWith([
      'worktree',
      'create',
      '--retry-launch',
      'ctx_old',
      '--retry-launch=ctx_old2',
      '--name',
      'demo'
    ])
    const command = recoveryCommandOf(error)
    expect(command).not.toContain('ctx_old')
    expect(command).not.toContain('--retry-launch=ctx_old2')
    expect(command).toContain('--name')
    expect(command).toContain('--retry-launch')
  })
})
