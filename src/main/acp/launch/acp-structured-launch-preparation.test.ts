import { expect, it, vi } from 'vitest'
import { prepareAcpLaunch } from './acp-structured-launch-preparation'

it('surfaces a shared-process startup failure as a launch-preparation error and releases launch files', async () => {
  const release = vi.fn(async () => undefined)
  const closedBeforeSpawn = vi.fn()
  const launch = {
    command: 'gjc',
    args: [],
    env: {},
    envToDelete: [],
    spec: {
      command: 'gjc',
      account: {},
      startSharedProcess: async () => {
        throw new Error('Oh no, the Gajae Code broker did not answer')
      }
    },
    release
  }
  const failure = await prepareAcpLaunch(async () => launch, closedBeforeSpawn).catch(
    (error: unknown) => error
  )
  expect(failure).toMatchObject({ reason: 'launchPreparationFailed' })
  expect(failure).toBeInstanceOf(Error)
  if (!(failure instanceof Error)) {
    throw failure
  }
  expect(failure.cause).toBeInstanceOf(Error)
  if (!(failure.cause instanceof Error)) {
    throw failure
  }
  expect(failure.cause.message).toMatch(/broker did not answer/)
  expect(release).toHaveBeenCalledOnce()
  expect(closedBeforeSpawn).toHaveBeenCalled()
})
