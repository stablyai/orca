import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  normalizeCommandPositionals,
  parseArgs,
  validateCommandAndFlags
} from '../../arguments/args'
import { specPaths } from '../../discovery/command-spec'
import { ROOT_HELP_TEXT_PRIMARY } from '../../discovery/root-help-text-primary'
import { dispatch } from '../../dispatch/dispatch'
import { RuntimeClient } from '../../runtime/client'
import { COMMAND_SPECS } from '../../specs'

const COMMAND_PATHS = COMMAND_SPECS.flatMap((spec) => specPaths(spec))

describe('orchestration brief CLI dispatch', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('dispatches raw argv through specs, manifest, lazy handler group, and RPC call', async () => {
    const preamble = 'You are working inside Orca, a multi-agent IDE.\n\n=== TASK ===\nDo work.'
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const client = new RuntimeClient('/tmp/orca-unused', 1_000, null, null)
    const callSpy = vi.spyOn(client, 'call').mockResolvedValue({
      id: 'req_1',
      ok: true,
      result: {
        dispatchId: 'ctx_7a1e3c9b4d2f',
        taskId: 'task_9f4b2c1d8e0a',
        fetchedAt: '2026-01-01T00:00:00.000Z',
        preamble
      },
      _meta: { runtimeId: 'rt_test' }
    })

    const argv = ['orchestration', 'brief', '--dispatch', 'ctx_7a1e3c9b4d2f']
    const parsed = normalizeCommandPositionals(
      COMMAND_SPECS,
      parseArgs(argv, COMMAND_PATHS, COMMAND_SPECS)
    )
    validateCommandAndFlags(COMMAND_SPECS, parsed)
    await dispatch(parsed.commandPath, {
      flags: parsed.flags,
      client,
      cwd: '/tmp',
      json: Boolean(parsed.flags.get('json')),
      rawArgs: argv
    })

    expect(parsed.commandPath).toEqual(['orchestration', 'brief'])
    expect(callSpy).toHaveBeenCalledWith('orchestration.brief', {
      dispatch: 'ctx_7a1e3c9b4d2f',
      devMode: false
    })
    expect(logSpy).toHaveBeenCalledWith(preamble)
    expect(ROOT_HELP_TEXT_PRIMARY).toContain('orchestration brief')
  })
})
