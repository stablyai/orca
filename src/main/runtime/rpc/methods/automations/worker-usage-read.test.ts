import { expect, it, vi } from 'vitest'
import type { RpcContext } from '../../core'
import { orchestrationReader } from '../../../orchestration/db/reader-worker/orchestration-reader-client'
import { recordAndReadWorkerUsage } from './worker-usage-read'

it("asks the client back when the worker rows can't be read, so automations still show", async () => {
  const read = vi
    .spyOn(orchestrationReader(), 'read')
    .mockRejectedValue(new Error('the orchestration reader timed out'))
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only these are read before the reader fails.
    const runtime = {
      parts: {
        orchestration: {
          getOrchestrationDb: () => ({}),
          agentUsageClients: () => ({ claudeUsage: null, codexUsage: null }),
          getRuntimeEnvironments: () => null
        }
      }
    } as unknown as RpcContext['runtime']
    expect(await recordAndReadWorkerUsage(runtime)).toEqual({ recorded: [], pending: true })
  } finally {
    read.mockRestore()
  }
})
