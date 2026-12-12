import { expect, it, vi } from 'vitest'
import { linearError } from '../../../linear/issues/context/linear-access-errors'
import { LinearWriteFailure } from '../../../linear/issues/linear-issue-write-support'
import { runLinearWriteAction } from './runtime-linear-write-action'

it('keeps a write that never started a failure, even when it is classified unconfirmed', async () => {
  const unconfirmed = vi.fn(() =>
    linearError('linear_write_unconfirmed', 'may have applied the write')
  )
  const error = await runLinearWriteAction(
    async () => ({ id: 'owner-1' }),
    async () => {
      throw new LinearWriteFailure('unconfirmed', 'The write never reached Linear.')
    },
    unconfirmed,
    () => linearError('linear_write_failed', 'mapped failure')
  ).catch((caught: unknown) => caught)

  expect(unconfirmed).not.toHaveBeenCalled()
  expect(error).toMatchObject({ code: 'linear_write_failed' })
})

it('reports a write that may have committed as unconfirmed once it started', async () => {
  const unconfirmed = vi.fn(() =>
    linearError('linear_write_unconfirmed', 'may have applied the write')
  )
  const error = await runLinearWriteAction(
    async () => ({ id: 'owner-1' }),
    async (_owner, { beforeInvoke }) => {
      beforeInvoke()
      throw new LinearWriteFailure('unconfirmed', 'Linear may have applied the write.')
    },
    unconfirmed,
    () => linearError('linear_write_failed', 'mapped failure')
  ).catch((caught: unknown) => caught)

  expect(unconfirmed).toHaveBeenCalledTimes(1)
  expect(error).toMatchObject({ code: 'linear_write_unconfirmed' })
})
