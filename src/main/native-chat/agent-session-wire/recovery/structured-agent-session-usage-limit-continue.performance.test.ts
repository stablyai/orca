import { expect, it, vi } from 'vitest'
import type { UsageLimitSweepDeps } from './structured-agent-session-host-background'
import { StructuredAgentSessionUsageLimitContinue } from './structured-agent-session-usage-limit-continue'

// #56777: evidence arriving during a sweep must not enumerate the open chats again.
it.each([100, 1_000])('keeps a queued evidence wake scoped with %i open chats', async (size) => {
  const chatIds = Array.from({ length: size }, (_, index) => String(index))
  const open = vi.fn(() => chatIds)
  const blocked = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  const apply = vi
    .fn()
    .mockImplementationOnce(async () => {
      started.resolve()
      await blocked.promise
    })
    .mockResolvedValue(undefined)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unloaded test chats use only the supplied host reads.
  const deps = {
    host: {
      store: { listVisibleSessionIds: open, listBackgroundSessionIds: () => [] },
      logger: { warn: vi.fn() }
    },
    sessions: new Map(),
    readSavedCut: async () => null,
    now: () => 1_060_000,
    beginAccountSwitch: () => ({ collect: () => {}, apply })
  } as unknown as UsageLimitSweepDeps
  const controller = new StructuredAgentSessionUsageLimitContinue(deps)
  const pass = controller.tick()
  try {
    await started.promise
    await controller.tick(true)
    await controller.tick(true)
    blocked.resolve()
    await pass
    expect(open).toHaveBeenCalledTimes(1)
    expect(apply).toHaveBeenCalledTimes(2)
  } finally {
    blocked.resolve()
    controller.dispose()
  }
})
