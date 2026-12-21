import { parentPort, workerData } from 'node:worker_threads'
import { ClaudeHookService } from '../../../claude/hook-service'
import { provisionClaudeAccountProfile } from './claude-profile-setup'
import type {
  ClaudeProfileHookPermission,
  ClaudeProfileSetupJob
} from './claude-profile-setup-worker'
import { installWorkerSendLedger } from '../../../worker-threads/worker-send-ledger'

installWorkerSendLedger('orca-claude-profile-setup')

if (!parentPort) {
  throw new Error('Claude account setup must run on a worker thread')
}
const port = parentPort
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runClaudeProfileSetupInWorker is the only spawner and passes a ClaudeProfileSetupJob.
const job = workerData as ClaudeProfileSetupJob

const queryPermission = (): Promise<ClaudeProfileHookPermission> =>
  new Promise((resolve) => {
    port.once('message', (message: ClaudeProfileHookPermission) => resolve(message))
    port.postMessage({ type: 'check-permission' })
  })

void provisionClaudeAccountProfile({
  dataRoot: job.dataRoot,
  profile: job.profile,
  userHome: job.userHome,
  userConfigDir: job.userConfigDir,
  installHooks: job.hooks
    ? ({ configDir }) =>
        new ClaudeHookService().install({ configDir, claudeVersion: job.claudeVersion })
    : null,
  getHookPermission: queryPermission,
  ...(job.excludeManagedHooks ? { excludeManagedHooks: true } : {})
})
  .then(
    (report) => port.postMessage({ ok: true, report }),
    (error: unknown) => port.postMessage({ ok: false, error: String(error) })
  )
  .finally(() => port.close())
