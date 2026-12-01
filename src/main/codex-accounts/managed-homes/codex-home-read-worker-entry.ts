import { parentPort, workerData } from 'node:worker_threads'
import { installWorkerSendLedger } from '../../worker-threads/worker-send-ledger'
import { hasCustomCodexHomeOverrideForLaunch } from '../../codex/configuration/homes/codex-real-home-path'
import { resolveHostCodexManagedHomeVerdict } from './host-codex-managed-home-ownership'
import { parseCodexHomeReadJob, type CodexHomeReadFacts } from './codex-home-read-worker'

installWorkerSendLedger('orca-codex-home-read')

if (!parentPort) {
  throw new Error('The Codex home read must run on a worker thread')
}
const port = parentPort
const job = parseCodexHomeReadJob(workerData)

// The same synchronous checks the host's own read runs, here off the main thread.
function read(): CodexHomeReadFacts {
  if (!job) {
    throw new Error('Malformed Codex home read job')
  }
  const verdict = job.ownership ? resolveHostCodexManagedHomeVerdict(job.ownership) : null
  // Skip shell-profile override reads when the managed-home verdict already determines the result.
  const customOverride =
    verdict?.kind === 'owned' || verdict?.kind === 'indeterminate'
      ? false
      : hasCustomCodexHomeOverrideForLaunch(job.launchEnv)
  return {
    customOverride,
    verdict:
      verdict?.kind === 'indeterminate'
        ? { kind: 'indeterminate', error: String(verdict.error) }
        : verdict
  }
}

try {
  port.postMessage({ ok: true, facts: read() })
} catch (error) {
  port.postMessage({ ok: false, error: String(error) })
} finally {
  port.close()
}
