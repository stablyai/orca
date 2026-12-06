import { afterEach, expect, it, vi } from 'vitest'
import { RuntimeClientError } from '../../runtime/connection/types'
import { cliErrorExitCode } from '../../output/cli-exit-code'
import { ORCHESTRATION_WORKER_CAPACITY_HANDLERS } from './worker-capacity-handlers'

afterEach(() => vi.restoreAllMocks())

const RECEIPT = {
  maxLive: 6,
  perRepo: { 'repo-a': 3 },
  live: 2,
  repo: { id: 'repo-a', live: 1, max: 3 }
}

function run(command: string, flags: Record<string, string>) {
  const call = vi.fn().mockResolvedValue({ id: '1', ok: true, result: RECEIPT, _meta: {} })
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const handler = ORCHESTRATION_WORKER_CAPACITY_HANDLERS[`orchestration ${command}`]!
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only flags, client.call and json.
  const context = { flags: new Map(Object.entries(flags)), client: { call }, json: false } as never
  return { call, log, done: handler(context) }
}

it('sets the host limit, a project limit, or removes one with none', async () => {
  const host = run('capacity-set', { max: '6' })
  await host.done
  expect(host.call).toHaveBeenCalledWith('orchestration.capacitySet', { max: 6 })
  expect(host.log).toHaveBeenCalledWith(
    expect.stringContaining('Live workers on this host: 2 (limit 6)')
  )
  const project = run('capacity-set', { max: '3', repo: 'id:repo-a' })
  await project.done
  expect(project.call).toHaveBeenCalledWith('orchestration.capacitySet', {
    max: 3,
    repo: 'id:repo-a'
  })
  const removed = run('capacity-set', { max: 'none' })
  await removed.done
  expect(removed.call).toHaveBeenCalledWith('orchestration.capacitySet', { max: null })
})

it('refuses a --max that is not a whole number before calling Orca', async () => {
  const bad = run('capacity-set', { max: '-1' })
  await expect(bad.done).rejects.toMatchObject({ code: 'invalid_argument' })
  expect(bad.call).not.toHaveBeenCalled()
})

it('exits 4 when worker-start is refused for capacity, and 1 for other orchestration failures', () => {
  const refused = new RuntimeClientError('capacity_exceeded', 'full')
  expect(cliErrorExitCode(refused, ['orchestration', 'worker-start'])).toBe(4)
  expect(cliErrorExitCode(new RuntimeClientError('task_not_found', 'x'), ['orchestration'])).toBe(1)
  expect(cliErrorExitCode(refused, ['terminal', 'create'])).toBe(1)
})
