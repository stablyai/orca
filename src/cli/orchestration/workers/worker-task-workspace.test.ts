import { expect, it, vi } from 'vitest'
import { ORCHESTRATION_TASK_WORKSPACE_ROUTING_CAPABILITY } from '../../../shared/orchestration/orchestration-runtime-capabilities'
import { RuntimeClient } from '../../runtime/client'
import { ORCHESTRATION_WORKER_LAUNCH_HANDLER } from './worker-launch-handler'

it.each([
  { state: 'failed', lastError: 'Agent launch refused' },
  { state: 'ready', lastError: undefined }
])('handles --keep-open on a $state delivery replay', async ({ state, lastError }) => {
  const dispatchId = 'ctx_123456789abc'
  const client = new RuntimeClient(process.cwd(), 1_000, null, null)
  const rpc = vi.spyOn(client, 'call').mockImplementation(async (method) => {
    const envelope = { id: 'request', ok: true as const, _meta: { runtimeId: 'routing-test' } }
    if (method === 'status.get') {
      return {
        ...envelope,
        result: { capabilities: [ORCHESTRATION_TASK_WORKSPACE_ROUTING_CAPABILITY] }
      }
    }
    if (method === 'orchestration.workerRetain') {
      return { ...envelope, result: { state: 'retained' } }
    }
    if (method === 'orchestration.workerStart') {
      return {
        ...envelope,
        result: {
          dispatchId,
          taskWorkspacePlan: {
            action: 'continue',
            state,
            lastError,
            dispatchId,
            group: { id: 'engineering', name: 'Engineering', hostId: 'local' },
            folder: { selector: 'folder:story', name: 'Story' },
            workspace: { kind: 'folder', selector: 'folder:story', name: 'Story' }
          }
        }
      }
    }
    throw new Error(`Unexpected method ${method}`)
  })
  const output = vi.spyOn(console, 'log').mockImplementation(() => {})
  const oldExitCode = process.exitCode
  process.exitCode = undefined
  try {
    await ORCHESTRATION_WORKER_LAUNCH_HANDLER['orchestration worker-start']({
      client,
      cwd: process.cwd(),
      json: true,
      flags: new Map<string, string | boolean>([
        ['task-scope', 'folder'],
        ['delivery', 'story'],
        ['item', '1'],
        ['spec', 'Implement story'],
        ['agent', 'codex'],
        ['from', 'term_fixture'],
        ['keep-open', true]
      ])
    })
    const parsed: unknown = JSON.parse(output.mock.calls[0]![0])
    if (state === 'failed') {
      expect(process.exitCode).toBe(1)
      expect(parsed).toMatchObject({
        result: {
          taskWorkspacePlan: { lastError: 'Agent launch refused' },
          recoveryCommand: expect.stringContaining(`worker-show --dispatch ${dispatchId}`)
        }
      })
    } else {
      expect(process.exitCode).toBeUndefined()
      expect(parsed).toMatchObject({ result: { dispatchId, keptOpen: true } })
      expect(rpc).toHaveBeenCalledWith('orchestration.workerRetain', { dispatch: dispatchId })
    }
  } finally {
    process.exitCode = oldExitCode
    output.mockRestore()
  }
})
