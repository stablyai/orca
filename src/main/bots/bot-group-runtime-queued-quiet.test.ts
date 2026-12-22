// A Send now asks a room's guard about the steers ahead of the card pressed only quietly, so its
// refusal records no failure on the room's turn: both doors to the guard pass that on.
import { beforeEach, expect, it, vi } from 'vitest'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

const guard = vi.hoisted(() => vi.fn())

vi.mock('./bot-group-stopped-turn', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  assertGroupQueuedMessageAllowed: guard
}))
vi.mock('./bot-group-recovery', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  retryBotGroupRecovery: () => {}
}))
vi.mock('./bot-group-store', () => ({ BotGroupStore: class {} }))

import { assertBotGroupQueuedMessageAllowed, BotGroupRuntime } from './bot-group-runtime'

const SESSION = 'bot-group-member-1'

function runtime(): OrcaRuntimeService {
  const db = { isClosed: false }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the guard's door reads only this
  return { getOrchestrationDb: () => db } as unknown as OrcaRuntimeService
}

beforeEach(() => {
  guard.mockReset()
})

it.each([
  ['quietly', true],
  ['as the drain does', undefined]
] as const)('asks the room guard %s through the runtime', (_n, quiet) => {
  const groups = new BotGroupRuntime(runtime())
  groups.assertQueuedMessageAllowed(SESSION, 'op-1', quiet)
  expect(guard).toHaveBeenCalledWith(groups, SESSION, 'op-1', quiet)
})

it.each([
  ['quietly', true],
  ['as the drain does', undefined]
] as const)("asks a member chat's room guard %s", (_n, quiet) => {
  assertBotGroupQueuedMessageAllowed(runtime(), SESSION, 'op-2', quiet)
  expect(guard).toHaveBeenCalledTimes(1)
  expect(guard.mock.calls[0]!.slice(1)).toEqual([SESSION, 'op-2', quiet])
})
