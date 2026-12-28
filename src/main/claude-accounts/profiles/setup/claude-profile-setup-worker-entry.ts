import { parentPort, workerData } from 'node:worker_threads'
import { ClaudeHookService } from '../../../claude/hook-service'
import { setWindowsClaudeHookHelperBlocked } from '../../../claude/hooks/windows-hook-helper-state'
import { provisionClaudeAccountProfile } from './claude-profile-setup'
import type { ClaudeProfileSetupJob } from './claude-profile-setup-worker'
import { installWorkerSendLedger } from '../../../worker-threads/worker-send-ledger'

installWorkerSendLedger('orca-claude-profile-setup')

if (!parentPort) {
  throw new Error('Claude account setup must run on a worker thread')
}
const port = parentPort
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runClaudeProfileSetupInWorker is the only spawner and passes a ClaudeProfileSetupJob.
const job = workerData as ClaudeProfileSetupJob
setWindowsClaudeHookHelperBlocked(job.windowsHookHelperBlocked === true)

void provisionClaudeAccountProfile({
  dataRoot: job.dataRoot,
  skipManagedHooks: job.skipManagedHooks,
  resumeHooksOnly: job.resumeHooksOnly,
  skipsPermissionGuard: job.skipsPermissionGuard,
  profile: job.profile,
  userHome: job.userHome,
  userConfigDir: job.userConfigDir,
  installHooks: job.hooks
    ? ({ configDir }) =>
        new ClaudeHookService().install({
          configDir,
          claudeVersion: job.claudeVersion,
          skipsPermissionGuard: job.skipsPermissionGuard
        })
    : null
})
  .then(
    (report) => port.postMessage({ ok: true, report }),
    (error: unknown) => port.postMessage({ ok: false, error: String(error) })
  )
  .finally(() => port.close())
