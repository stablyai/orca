import { afterEach, describe, expect, it, vi } from 'vitest'
import { RuntimeClient } from '../../runtime/client'
import { ORCHESTRATION_WORKER_TERMINAL_HANDLERS } from './worker-terminal-handlers'
import type { WorkerListResult } from './worker-view-results'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

// A remote worker whose Run queue stopped importing: every list view names the command that moves it on.
const STUCK: WorkerListResult = {
  workers: [
    {
      dispatchId: 'ctx_remote000001',
      taskId: 'task_remote00001',
      runId: 'run_1',
      workerState: 'ready',
      dispatchStatus: 'dispatched',
      agentTerminalHandle: null,
      terminalState: null,
      server: {
        name: 'Server',
        asOf: '2026-12-05T10:00:00.000Z',
        importError: 'unreadable item 7'
      }
    }
  ],
  counts: {}
}

async function list(flags: [string, string | boolean][], json: boolean): Promise<string> {
  vi.stubEnv('ORCA_CLI_COMMAND', 'orca-dev')
  const client = new RuntimeClient('/unused', undefined, null, null, 'orca')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worker-list reads only `result` of the response.
  vi.spyOn(client, 'call').mockResolvedValue({
    id: '1',
    ok: true,
    result: STUCK,
    _meta: {}
  } as never)
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
  await ORCHESTRATION_WORKER_TERMINAL_HANDLERS['orchestration worker-list']({
    flags: new Map([['run', 'run_1'], ...flags]),
    client,
    cwd: '/unused',
    json
  })
  return log.mock.calls.map((call) => String(call[0])).join('\n')
}

describe('worker-list for a remote worker whose queue stopped importing', () => {
  it('names worker-reimport with the configured executable', async () => {
    expect(await list([], true)).toContain(
      'orca-dev orchestration worker-reimport --dispatch ctx_remote000001'
    )
  })

  it('names it in the full list too', async () => {
    expect(await list([['full', true]], false)).toContain(
      'import-stuck="unreadable item 7" terminal=none next=orca-dev orchestration worker-reimport --dispatch ctx_remote000001'
    )
  })
})
