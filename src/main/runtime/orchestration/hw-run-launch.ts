import { z } from 'zod'
import type { OrcaRuntimeService } from '../orca-runtime'
import type { HwRunReceipt } from './hw-run-admission'
import { startWorker } from '../rpc/methods/orchestration/worker/worker-start-method'
import type { OrchestrationSessionCaller } from './addressing/orchestration-caller-identity'
import {
  createOrcaSessionId,
  formatOrcaSessionAddress
} from '../../../shared/agent-session/identity/orca-session-address'

type Submit = {
  actor: { issuer: string; subject: string }
  jobId: string
  projectRef: string
  requestKey: string
  description: string
}

const nativeId = /^[A-Za-z0-9_-]{1,80}$/
const receiptSchema = z.lazy(() =>
  z.object({
    runId: z.string().regex(nativeId),
    taskId: z.string().regex(nativeId),
    dispatchId: z.string().regex(nativeId)
  })
)

/** The job's own handle-less chat: it coordinates one Run and has no terminal or workspace. */
function hwRunCaller(jobId: string): OrchestrationSessionCaller {
  // The length prefix keeps the id unique, and inside the session-id pattern, for any job id.
  const sessionId = createOrcaSessionId(() => `hwrun-${jobId.length}-${jobId}`)
  return Object.freeze({
    address: formatOrcaSessionAddress(sessionId),
    terminalHandle: null,
    paneKey: null,
    orcaSessionId: sessionId,
    sessionId,
    workspaceId: ''
  })
}

export function createHwRunLauncher(runtime: OrcaRuntimeService) {
  return async (request: Submit, nativeRepoId: string, checkAdmission: () => Promise<void>) => {
    const caller = hwRunCaller(request.jobId)
    // The Run is bound to the job's chat, so admission must still hold when the worker starts.
    await checkAdmission()
    const receipt: HwRunReceipt = receiptSchema.parse(
      await startWorker(
        {
          from: caller.address,
          spec: request.description,
          worktree: 'new-top-level',
          repo: `id:${nativeRepoId}`,
          agent: 'codex'
        },
        { runtime, orchestrationCaller: caller }
      )
    )
    return receipt
  }
}
