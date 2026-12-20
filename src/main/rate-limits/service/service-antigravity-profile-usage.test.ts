// @orca-isolated-worker The billed-turn hold intentionally lasts until process exit.
import { realpath } from 'node:fs/promises'
import { beforeEach, expect, it, vi } from 'vitest'
import * as delay from '../../../shared/concurrency/abort-aware-delay'
import * as isolation from '../../antigravity/profiles/agy-isolation-capability'
import { createAntigravityAccountUsageRecorder } from '../providers/antigravity/antigravity-account-usage'
import * as inactive from '../providers/antigravity/antigravity-inactive-account-usage'
import * as program from '../providers/antigravity/antigravity-usage-host-program'
import {
  profiles,
  output,
  host
} from '../providers/antigravity/antigravity-profile-usage.test-fixture'
import { RateLimitService } from './rate-limit-service'

class Service extends RateLimitService {
  poll() {
    return this.fetchAntigravityOnly()
  }
  cancel() {
    this.abortAntigravityUsageFetch()
  }
}
beforeEach(async () => {
  vi.spyOn(isolation, 'probeAgyIsolationCapability').mockResolvedValue({
    status: 'supported',
    binaryPath: await realpath(process.execPath),
    version: '1.5.22',
    supportsUnified: false
  })
  vi.spyOn(inactive, 'sweepStaleInactiveAntigravityHomes').mockResolvedValue()
})

async function setup(size = 2) {
  const { runner, select } = await profiles(size)
  vi.spyOn(program, 'prepareHostAntigravityRunner').mockResolvedValue(runner)
  const service = new Service()
  const recorder = createAntigravityAccountUsageRecorder()
  service.setAntigravityAccountUsageRecorder(recorder)
  const run = vi.spyOn(runner, 'run')
  return { service, select, run, recorder }
}

it('holds a challenged login through automatic switch retries until user refresh', async () => {
  const { service, select, run } = await setup()
  run.mockImplementationOnce(async () => {
    await select('a1', 'away')
    await select('a0', 'back')
    return { ...output(''), code: 1, stderr: 'Authentication required. Please visit the URL' }
  })
  await service.poll()
  expect(run).toHaveBeenCalledTimes(1)
  await service.refreshForAntigravityAccountChange(host, { awaitFetch: true })
  expect(run).toHaveBeenCalledTimes(1)
  expect((await service.refreshAntigravity()).antigravity?.status).toBe('ok')
  expect(run).toHaveBeenCalledTimes(2)
})

it.skipIf(process.platform !== 'linux')(
  'drops a pending batch cancelled during stagger',
  async () => {
    const { service, recorder, run } = await setup(3)
    vi.spyOn(delay, 'delayUnlessAborted').mockImplementationOnce(async () => service.cancel())
    await service.fetchInactiveAntigravityAccountsOnOpen()
    expect(run).toHaveBeenCalledTimes(1)
    expect((await recorder.readSnapshot(host)).accounts[1]?.rateLimits).toBeNull()
  }
)

it.skipIf(process.platform !== 'linux').each([
  [true, 60000],
  [false, 300000]
] as const)('retains the active read floor after a switch with force=%s', async (force, floor) => {
  const { service, select, run } = await setup()
  const start = 1_800_000_000_000
  const clock = vi.spyOn(Date, 'now').mockReturnValue(start)
  await service.poll()
  expect(run).toHaveBeenCalledTimes(1)
  await select('a1', 'away')
  for (const elapsed of [1000, floor - 1, floor]) {
    clock.mockReturnValue(start + elapsed)
    await service.fetchInactiveAntigravityAccountsOnOpen(force)
    expect(run).toHaveBeenCalledTimes(elapsed === floor ? 2 : 1)
  }
})

it('suppresses mixed billed usage and blocks future polls', async () => {
  const { service, run, recorder } = await setup()
  run.mockResolvedValue(output(`${output().stdout}\n{"num_turns":1}`))
  await service.poll()
  expect((await recorder.readSnapshot(host)).accounts[0]?.rateLimits).toBeNull()
  await service.refreshAntigravity()
  expect(run).toHaveBeenCalledTimes(1)
})
