import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  normalizeCommandPositionals,
  parseArgs,
  validateCommandAndFlags
} from '../../arguments/args'
import { specPaths } from '../../discovery/command-spec'
import { dispatch } from '../../dispatch/dispatch'
import { RuntimeClient } from '../../runtime/client'
import { COMMAND_SPECS } from '../../specs'

const COMMAND_PATHS = COMMAND_SPECS.flatMap((spec) => specPaths(spec))

async function runCliCommand(argv: string[], rpcResult: Record<string, unknown>) {
  const lines: string[] = []
  vi.spyOn(console, 'log').mockImplementation((line) => {
    lines.push(String(line))
  })
  const client = new RuntimeClient('/tmp/orca-unused', 1_000, null, null)
  vi.spyOn(client, 'call').mockResolvedValue({
    id: 'req_1',
    ok: true,
    result: rpcResult,
    _meta: { runtimeId: 'rt_test' }
  })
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
  return lines
}

describe('orchestration dispatch and dispatch-show JSON keys', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('adds top-level dispatchId, taskId, and status beside dispatch for dispatch --json', async () => {
    const dispatchRecord = {
      id: 'ctx_7a1e3c9b4d2f',
      task_id: 'task_9f4b2c1d8e0a',
      status: 'dispatched'
    }
    const lines = await runCliCommand(
      [
        'orchestration',
        'dispatch',
        '--task',
        'task_9f4b2c1d8e0a',
        '--to',
        'term_worker',
        '--from',
        'term_coord',
        '--json'
      ],
      { dispatch: dispatchRecord, injected: true }
    )

    expect(JSON.parse(lines[0]!)).toEqual({
      ok: true,
      result: {
        dispatchId: 'ctx_7a1e3c9b4d2f',
        taskId: 'task_9f4b2c1d8e0a',
        status: 'dispatched',
        dispatch: dispatchRecord,
        injected: true
      }
    })
  })

  it('preserves dry-run dispatch --json when dispatch is null', async () => {
    const lines = await runCliCommand(
      [
        'orchestration',
        'dispatch',
        '--task',
        'task_9f4b2c1d8e0a',
        '--from',
        'term_coord',
        '--dry-run',
        '--json'
      ],
      { dispatch: null, dryRun: true, preamble: 'preview' }
    )

    expect(JSON.parse(lines[0]!)).toEqual({
      ok: true,
      result: { dispatch: null, dryRun: true, preamble: 'preview' }
    })
  })

  it('adds top-level dispatchId, taskId, and status beside dispatch for dispatch-show --json', async () => {
    const dispatchRecord = {
      id: 'ctx_7a1e3c9b4d2f',
      task_id: 'task_9f4b2c1d8e0a',
      status: 'completed'
    }
    const lines = await runCliCommand(
      ['orchestration', 'dispatch-show', '--task', 'task_9f4b2c1d8e0a', '--json'],
      { dispatch: dispatchRecord }
    )

    expect(JSON.parse(lines[0]!)).toEqual({
      ok: true,
      result: {
        dispatchId: 'ctx_7a1e3c9b4d2f',
        taskId: 'task_9f4b2c1d8e0a',
        status: 'completed',
        dispatch: dispatchRecord
      }
    })
  })

  it('preserves null dispatch-show --json and plain text output', async () => {
    const jsonLines = await runCliCommand(
      ['orchestration', 'dispatch-show', '--task', 'task_9f4b2c1d8e0a', '--json'],
      { dispatch: null }
    )
    expect(JSON.parse(jsonLines[0]!)).toEqual({ ok: true, result: { dispatch: null } })

    const textLines = await runCliCommand(
      ['orchestration', 'dispatch-show', '--task', 'task_9f4b2c1d8e0a'],
      {
        dispatch: {
          id: 'ctx_7a1e3c9b4d2f',
          task_id: 'task_9f4b2c1d8e0a',
          status: 'dispatched'
        }
      }
    )
    expect(textLines[0]).toBe('ctx_7a1e3c9b4d2f task=task_9f4b2c1d8e0a [dispatched]')
  })
})
