import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HandlerContext } from '../../dispatch/dispatch'
import { ORCHESTRATION_DISPATCH_INSPECTION_HANDLERS } from './dispatch-handlers'

describe('orchestration brief CLI handler', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('prints the raw brief preamble verbatim when --json is not set', async () => {
    const preamble = 'You are working inside Orca, a multi-agent IDE.\n\n=== TASK ===\nDo work.'
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const callSpy = vi.fn().mockResolvedValue({
      id: 'req_1',
      ok: true,
      result: {
        dispatchId: 'ctx_7a1e3c9b4d2f',
        taskId: 'task_9f4b2c1d8e0a',
        fetchedAt: '2026-01-01T00:00:00.000Z',
        preamble
      }
    })
    const cliHandler = ORCHESTRATION_DISPATCH_INSPECTION_HANDLERS['orchestration brief']
    await cliHandler({
      flags: new Map([['dispatch', 'ctx_7a1e3c9b4d2f']]),
      json: false,
      cwd: process.cwd(),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: orchestration brief handler reads only client.call.
      client: { call: callSpy } as unknown as HandlerContext['client']
    })

    expect(callSpy).toHaveBeenCalledWith('orchestration.brief', {
      dispatch: 'ctx_7a1e3c9b4d2f',
      devMode: false
    })
    expect(logSpy).toHaveBeenCalledWith(preamble)
  })
})
