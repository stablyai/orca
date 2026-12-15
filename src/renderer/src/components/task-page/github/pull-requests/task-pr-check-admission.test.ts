import { expect, it } from 'vitest'
import { readTaskPRChecks } from './task-pr-check-admission'

it('keeps local Checks reads moving while a remote host is stalled', async () => {
  const remote = { kind: 'environment', environmentId: 'env-1' } as const
  const stalled: (() => void)[] = []
  const stall = () =>
    new Promise<void>((resolve) => {
      stalled.push(resolve)
    })
  const remoteReads = [stall, stall, stall].map((read) => readTaskPRChecks(remote, undefined, read))
  await Promise.resolve()
  expect(stalled).toHaveLength(2)

  await expect(readTaskPRChecks({ kind: 'local' }, undefined, async () => 'local')).resolves.toBe(
    'local'
  )
  expect(stalled).toHaveLength(2)

  stalled[0]()
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(stalled).toHaveLength(3)
  stalled[1]()
  stalled[2]()
  await Promise.all(remoteReads)
})
