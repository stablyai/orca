import { afterEach, expect, it, vi } from 'vitest'
import { runCliMain } from '../../cli-main'
import { RuntimeClient } from '../../runtime/client'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  process.exitCode = undefined
})

function stubLocalEnv(): void {
  vi.stubEnv('ORCA_TERMINAL_HANDLE', '')
  vi.stubEnv('ORCA_PANE_KEY', '')
  vi.stubEnv('ORCA_AGENT_SESSION_ID', '')
  vi.stubEnv('ORCA_ENVIRONMENT', '')
  vi.stubEnv('ORCA_PAIRING_CODE', '')
  vi.stubEnv('ORCA_REMOTE_PAIRING', '')
  vi.stubEnv('ORCA_RUNTIME_SOURCE_ID', '')
  vi.stubEnv('ORCA_RUNTIME_SOURCE_INCARNATION', '')
  vi.stubEnv('ORCA_RUNTIME_SOURCE_PROFILE_PATH', '')
}

async function runWorkerStart(argv: string[]): Promise<{
  output: string
  calls: { method: string; params: unknown }[]
}> {
  stubLocalEnv()
  const calls: { method: string; params: unknown }[] = []
  vi.spyOn(RuntimeClient.prototype, 'call').mockImplementation(async (method, params) => {
    calls.push({ method, params })
    if (method !== 'orchestration.workerStart') {
      throw new Error(`unexpected ${method}`)
    }
    return {
      id: 'call',
      ok: true,
      result: { dispatchId: 'ctx_1', taskId: 'task_1', state: 'ready' },
      _meta: { runtimeId: 'host' }
    }
  })
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  await runCliMain(argv, process.cwd())
  return {
    output: log.mock.calls.map((call) => call.join(' ')).join('\n'),
    calls
  }
}

it('forwards worker-start --kind reviewer to the runtime', async () => {
  const { calls } = await runWorkerStart([
    'orchestration',
    'worker-start',
    '--agent',
    'codex',
    '--spec',
    'Review the redirect fix',
    '--from',
    'term_coord',
    '--kind',
    'reviewer',
    '--json'
  ])
  expect(calls).toHaveLength(1)
  expect(calls[0]?.method).toBe('orchestration.workerStart')
  expect(calls[0]?.params).toMatchObject({ kind: 'reviewer' })
  expect(process.exitCode).toBeUndefined()
})

it('omits kind when worker-start is not given one', async () => {
  const { calls } = await runWorkerStart([
    'orchestration',
    'worker-start',
    '--agent',
    'codex',
    '--spec',
    'Ship the schema fields',
    '--from',
    'term_coord',
    '--json'
  ])
  expect(calls).toHaveLength(1)
  expect(calls[0]?.params).not.toHaveProperty('kind')
})

it('refuses an unknown worker-start --kind before any request', async () => {
  const { output, calls } = await runWorkerStart([
    'orchestration',
    'worker-start',
    '--agent',
    'codex',
    '--spec',
    'Review the redirect fix',
    '--from',
    'term_coord',
    '--kind',
    'approver',
    '--json'
  ])
  expect(calls).toEqual([])
  expect(process.exitCode).toBe(1)
  expect(JSON.parse(output)).toMatchObject({ error: { code: 'invalid_argument' } })
})
