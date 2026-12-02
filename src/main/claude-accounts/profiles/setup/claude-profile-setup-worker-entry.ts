import { parentPort, workerData } from 'node:worker_threads'
import { defaultClaudeConfigDir } from '../../../claude/structured/launch/claude-config-dir-pin'
import { readClaudeThemeOwnership } from '../../../claude/theme-sync/claude-code-theme-ownership'
import { provisionClaudeAccountProfile } from './claude-profile-setup'
import type { ClaudeProfileWorkerData } from './claude-profile-setup-worker'
import { ClaudeProfileSettingsSession } from './claude-profile-settings-session'
import { installWorkerSendLedger } from '../../../worker-threads/worker-send-ledger'

installWorkerSendLedger('orca-claude-profile-setup')

if (!parentPort) {
  throw new Error('Claude account setup must run on a worker thread')
}
const port = parentPort
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: claude-profile-setup-worker.ts is the only spawner and passes a ClaudeProfileWorkerData.
const job = workerData as ClaudeProfileWorkerData

if (job.kind === 'settings') {
  const { data } = job
  // Theme sync keys its record by the folder path it was given for the System default.
  const themeKey = defaultClaudeConfigDir({ CLAUDE_CONFIG_DIR: data.userConfigDir })
  const session = new ClaudeProfileSettingsSession(data, {
    post: (message) => port.postMessage(message),
    readThemeBeforeOrca: async () =>
      (await readClaudeThemeOwnership())?.get(themeKey)?.previousTheme
  })
  port.on('message', (message) => session.receive(message))
  void session.run().finally(() => port.close())
} else {
  void provisionClaudeAccountProfile({
    dataRoot: job.dataRoot,
    profile: job.profile,
    userHome: job.userHome,
    userConfigDir: job.userConfigDir,
    // A settings session syncs these in turn with Orca's other writers of the account's file.
    installHooks: null,
    syncSettings: false
  })
    .then(
      (report) => port.postMessage({ ok: true, report }),
      (error: unknown) => port.postMessage({ ok: false, error: String(error) })
    )
    .finally(() => port.close())
}
