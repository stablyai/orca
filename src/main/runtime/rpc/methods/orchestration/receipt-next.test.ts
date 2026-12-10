import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { orchestrationReader } from '../../../orchestration/db/reader-worker/orchestration-reader-client'
import { withRunCheckNext } from './receipt-next'

describe('withRunCheckNext', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('returns an empty check without its hint when the projection read fails', async () => {
    vi.spyOn(orchestrationReader(), 'read').mockImplementation(async (_connection, read) => {
      if (read === 'workerReportWaitRows') {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the projection reads only these two fields before its attention read.
        return [[{ dispatchId: 'dispatch_1', agentTerminalHandle: null }]] as never
      }
      throw new Error('orchestration read failed: the orchestration reader timed out after 10000ms')
    })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the projection fails at its first reader read, before any other runtime member is used.
    const runtime = {
      getOrchestrationDb: () => ({}),
      getOrchestrationFleetAgentStatusSnapshot: () => []
    } as unknown as OrcaRuntimeService
    const check = { runId: 'run_1', count: 0 }

    await expect(withRunCheckNext(runtime, check)).resolves.toBe(check)
  })
})
