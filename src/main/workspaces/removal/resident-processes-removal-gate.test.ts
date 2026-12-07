import { beforeEach, expect, it, vi } from 'vitest'

const assertNoWorktreeResidentProcesses = vi.hoisted(() =>
  vi.fn<(path: string, policy: unknown, flow: string) => Promise<void>>()
)
vi.mock('./worktree-resident-processes', () => ({ assertNoWorktreeResidentProcesses }))

const { refusingResidentProcesses } = await import('./resident-processes-removal-gate')

const policy = { checkWorkspaceProcesses: true }
const gate = { finish: vi.fn(async (_removed: boolean) => undefined) }
const acquire = vi.fn(async (_path: string) => gate)

beforeEach(() => {
  assertNoWorktreeResidentProcesses.mockReset()
  gate.finish.mockClear()
  acquire.mockClear()
})

it('takes the removal gate in the calling tick, before the process check', () => {
  assertNoWorktreeResidentProcesses.mockResolvedValue(undefined)

  void refusingResidentProcesses(acquire, policy, 'local')('/wt')

  // A resumed removal releases its startup fence in this same tick.
  expect(acquire).toHaveBeenCalledWith('/wt')
  expect(assertNoWorktreeResidentProcesses).not.toHaveBeenCalled()
})

it('releases the gate without deleting and rethrows when processes refuse the retry', async () => {
  const refusal = new Error('processes outside Orca use the folder')
  assertNoWorktreeResidentProcesses.mockRejectedValue(refusal)

  await expect(refusingResidentProcesses(acquire, policy, 'local')('/trash/wt')).rejects.toBe(
    refusal
  )

  expect(assertNoWorktreeResidentProcesses).toHaveBeenCalledWith('/trash/wt', policy, 'local')
  expect(gate.finish).toHaveBeenCalledWith(false)
})

it('hands the gate on when nothing outside Orca uses the folder', async () => {
  assertNoWorktreeResidentProcesses.mockResolvedValue(undefined)

  await expect(refusingResidentProcesses(acquire, policy, 'remote')('/wt')).resolves.toBe(gate)

  expect(gate.finish).not.toHaveBeenCalled()
})
