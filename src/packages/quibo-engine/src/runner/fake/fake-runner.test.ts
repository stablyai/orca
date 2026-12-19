import { expect, it } from 'vitest'
import type { EngineContext, RunRequest } from '../../contracts'
import { createFakeRunner } from '.'

const request = (number: number): RunRequest =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake reads only these fields
  ({ ticket: { id: `t${number}`, number }, claimNumber: 1 }) as RunRequest

const runnerFor = (fakeRunner: unknown) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake reads only config.options
  createFakeRunner({ config: { options: { fakeRunner } } } as unknown as EngineContext)

it('never reports a hanging or unknown run as dead until it is stopped', async () => {
  const runner = runnerFor({ tickets: { 1: { outcome: 'hang' }, 2: { outcome: 'unknown' } } })
  const hung = await runner.start(request(1))
  const unknown = await runner.start(request(2))

  const pending = Symbol('pending')
  const early = await Promise.race([
    runner.outcome(hung),
    new Promise((resolve) => setImmediate(resolve, pending))
  ])
  expect(early).toBe(pending)
  await runner.cleanup(hung)
  expect(await runner.sessions()).toEqual([hung, unknown])
  expect(await runner.state(hung)).toBe('live')
  expect(await runner.state(unknown)).toBe('cannot-tell')
  expect(await runnerFor({}).state(hung)).toBe('cannot-tell')

  await runner.stop(hung)
  expect(await runner.state(hung)).toBe('dead')
  expect(await runner.outcome(hung)).toMatchObject({ kind: 'crash' })
})
