import { parentPort, workerData } from 'node:worker_threads'
import { ClaudeHookService } from '../../../claude/hook-service'
import { setWindowsClaudeHookHelperBlocked } from '../../../claude/hooks/windows-hook-helper-state'
import { dropClaudeConfigServers } from '../../../claude/configuration/claude-config-server-drop'
import { provisionClaudeAccountProfile } from './claude-profile-setup'
import type { ClaudeProfileSetupJob, ClaudeProfileWorkerJob } from './claude-profile-setup-worker'
import { installWorkerSendLedger } from '../../../worker-threads/worker-send-ledger'

installWorkerSendLedger('orca-claude-profile-setup')

if (!parentPort) {
  throw new Error('Claude account setup must run on a worker thread')
}
const port = parentPort
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: claude-profile-setup-worker.ts is the only spawner and passes a ClaudeProfileWorkerJob.
const job = workerData as ClaudeProfileWorkerJob

async function setUpProfile(job: ClaudeProfileSetupJob) {
  setWindowsClaudeHookHelperBlocked(job.windowsHookHelperBlocked === true)
  return provisionClaudeAccountProfile({
    dataRoot: job.dataRoot,
    skipManagedHooks: job.skipManagedHooks,
    resumeHooksOnly: job.resumeHooksOnly,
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
}

const run = async () =>
  'configServerDrop' in job ? dropClaudeConfigServers(job.configServerDrop) : setUpProfile(job)

void run()
  .then(
    (report) => port.postMessage({ ok: true, report }),
    (error: unknown) => {
      const shown = 'configServerDrop' in job && error instanceof Error ? error.message : error
      port.postMessage({ ok: false, error: String(shown) })
    }
  )
  .finally(() => port.close())
