import { parentPort, workerData } from 'node:worker_threads'
import { defaultClaudeConfigDir } from '../../../claude/structured/launch/claude-config-dir-pin'
import { readClaudeThemeOwnership } from '../../../claude/theme-sync/claude-code-theme-ownership'
import { provisionClaudeAccountProfile } from './claude-profile-setup'
import type { ClaudeProfileReport } from '../claude-profile-report'
import type {
  ClaudeProfileSetupWorkerOutput,
  ClaudeProfileWorkerData
} from './claude-profile-setup-worker'
import {
  ClaudeProfileSettingsSession,
  claudeProfileHookInstaller,
  readClaudeProfileSettingsSource,
  syncClaudeProfileAccountSettings
} from './claude-profile-settings-session'
import { installWorkerSendLedger } from '../../../worker-threads/worker-send-ledger'

installWorkerSendLedger('orca-claude-profile-setup')

if (!parentPort) {
  throw new Error('Claude account setup must run on a worker thread')
}
const port = parentPort
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: claude-profile-setup-worker.ts is the only spawner and passes a ClaudeProfileWorkerData.
const job = workerData as ClaudeProfileWorkerData

// Theme sync keys its record by the folder path it was given for the System default.
function themeBeforeOrca(
  userConfigDir: string | undefined
): () => Promise<string | null | undefined> {
  const themeKey = defaultClaudeConfigDir({ CLAUDE_CONFIG_DIR: userConfigDir })
  return async () => (await readClaudeThemeOwnership())?.get(themeKey)?.previousTheme
}

function post(message: ClaudeProfileSetupWorkerOutput): void {
  port.postMessage(message)
}

if (job.kind === 'settings') {
  const { data } = job
  const session = new ClaudeProfileSettingsSession(data, {
    post: (message) => port.postMessage(message),
    readThemeBeforeOrca: themeBeforeOrca(data.userConfigDir)
  })
  port.on('message', (message) => session.receive(message))
  void session.run().finally(() => port.close())
} else {
  const data = {
    dataRoot: job.dataRoot,
    userHome: job.userHome,
    userConfigDir: job.userConfigDir,
    hooks: job.hooks,
    claudeVersion: job.claudeVersion
  }
  // Asks main for the writer turn; the System file is read only once it is granted.
  const syncSettingsInTurn = (firstSetup: boolean): Promise<ClaudeProfileReport | null> =>
    new Promise((resolve, reject) => {
      const answer = (message: { type: string }): void => {
        port.off('message', answer)
        if (message.type !== 'settings-go') {
          resolve(null)
          return
        }
        readClaudeProfileSettingsSource(data, themeBeforeOrca(data.userConfigDir))
          .then((source) =>
            syncClaudeProfileAccountSettings(
              data,
              job.profile,
              source,
              claudeProfileHookInstaller(data),
              {
                inSetup: true
              }
            )
          )
          .then((report) => {
            post({ type: 'settings-done', report })
            resolve(report)
          }, reject)
      }
      port.on('message', answer)
      post({ type: 'settings-turn', firstSetup })
    })
  void provisionClaudeAccountProfile({
    dataRoot: job.dataRoot,
    profile: job.profile,
    userHome: job.userHome,
    userConfigDir: job.userConfigDir,
    installHooks: null,
    syncSettingsInTurn
  })
    .then(
      (report) => post({ type: 'result', ok: true, report }),
      (error: unknown) => post({ type: 'result', ok: false, error: String(error) })
    )
    .finally(() => port.close())
}
