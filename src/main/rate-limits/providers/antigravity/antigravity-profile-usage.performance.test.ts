import { runProcess } from '@orca/process-host'
import * as fs from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { fetchInactiveAntigravityAccountUsage } from './antigravity-inactive-account-usage'
import {
  startInactiveAntigravityFetch,
  prepareInactiveRunner,
  type InactiveAntigravityQueueHost
} from '../../service/service-inactive-antigravity'
import { createAntigravityAccountUsageRecorder } from './antigravity-account-usage'
import * as program from './antigravity-usage-host-program'
import { host, output, profiles } from './antigravity-profile-usage.test-fixture'

vi.mock('@orca/process-host', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  runProcess: vi.fn()
}))
vi.mock('node:fs/promises', async (original) => {
  const originalFs = await original<typeof fs>()
  return { ...originalFs, readdir: vi.fn(originalFs.readdir) }
})
vi.mock('./antigravity-inactive-account-usage', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  sweepStaleInactiveAntigravityHomes: async () => {}
}))

// #74641 follow-up: per-account metadata loads and incompatible CLI launches multiplied across an inactive pass.
it.skipIf(process.platform !== 'linux').each([100, 1000])(
  'shares profile indexes and rejects an incompatible runner once across %i accounts',
  async (size) => {
    const { select, runner, root, data } = await profiles(size)
    await select(null, 'stable-generation')
    const recorder = createAntigravityAccountUsageRecorder()
    const parse = vi.spyOn(JSON, 'parse')
    const snapshot = await recorder.readInactiveCandidates!(host)
    expect(snapshot.accounts).toHaveLength(size)
    const command = join(data, 'agy')
    const replace = async () => {
      await fs.writeFile(`${command}.new`, Buffer.from('7f454c46', 'hex'), { mode: 0o700 })
      await fs.truncate(`${command}.new`, 16 * 1024 * 1024)
      await fs.rename(`${command}.new`, command)
    }
    await replace()
    vi.spyOn(program, 'prepareHostAntigravityRunner').mockResolvedValue({
      ...runner,
      program: command
    })
    const run = vi.mocked(runProcess).mockReset()
    run.mockImplementation(async ({ args }) =>
      output(args?.includes('--version') ? '1.5.22' : 'unsupported')
    )
    const controller = new AbortController()
    const queue: InactiveAntigravityQueueHost = {
      state: {
        inFlight: null,
        forceQueued: false,
        signInHolds: new Map(),
        lastReadAt: new Map(),
        readStatus: new Map(),
        inFlightProbes: new Map()
      },
      target: () => host,
      recorder: () => recorder,
      beginCycle: () => ({ controller, signal: controller.signal }),
      finishCycle: () => {},
      isEnabled: () => true,
      isStopped: () => false,
      isActiveLaneFetching: () => false,
      waitForActiveLaneIdle: async () => {},
      antigravityGeneration: () => 1,
      networkProxySettings: () => undefined,
      publishAccounts: () => {},
      publishReadStatus: () => {}
    }
    await startInactiveAntigravityFetch(queue, false)
    expect(run).toHaveBeenCalledTimes(2)
    expect(queue.state.readStatus.size).toBe(size)
    expect(queue.state.lastReadAt.size).toBe(0)
    await replace()
    run.mockImplementation(async ({ args }) => {
      if (args?.includes('--version')) {
        return output('1.5.22')
      }
      if (args?.includes('--help')) {
        return output('--gemini-dir path\n--app-data-dir path')
      }
      await fs.mkdir(join(args![2]!, 'probe-app-data', 'log'), { recursive: true })
      return output('')
    })
    const ready = await prepareInactiveRunner(queue, controller.signal, () => false)
    expect(ready?.verifiedVersion).toBe('1.5.22')
    for (const account of snapshot.accounts) {
      const result = await fetchInactiveAntigravityAccountUsage(account, ready!)
      expect(result.kind).toBe('ok')
    }
    expect(parse.mock.calls.filter(([text]) => text.includes('stable-generation'))).toHaveLength(1)
    parse.mockRestore()
    expect(vi.mocked(fs.readdir).mock.calls.filter(([dir]) => dir === root)).toHaveLength(1)
  }
)
