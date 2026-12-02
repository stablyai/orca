import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { claudeProfileMarkerPath } from '../claude-profile-paths'
import type { ClaudeProfileReport } from '../claude-profile-report'
import type { ClaudeProfileSetupReport } from './claude-profile-setup'
import {
  ClaudeProfileSettingsSession,
  readClaudeProfileSettingsSource,
  syncClaudeProfileAccountSettings,
  type ClaudeProfileSettingsSessionData,
  type ClaudeProfileSettingsSessionOutput
} from './claude-profile-settings-session'
import type {
  ClaudeProfileSettingsSessionHandle,
  runClaudeProfileSetupInWorker
} from './claude-profile-setup-worker'

export type InProcessSettingsSessions = {
  open: (data: ClaudeProfileSettingsSessionData) => Promise<ClaudeProfileSettingsSessionHandle>
  /** Sessions opened so far. */
  opened: number
  /** Every account the sessions synced, in order. */
  synced: string[]
}

/**
 * The worker's settings session run in this process, with messages delivered asynchronously as
 * between threads. `beforeRead` runs before each read of Orca's theme record, which happens right after the
 * System default settings.json is read while it holds Orca's theme.
 */
export function inProcessSettingsSessions(
  options: {
    beforeRead?: () => Promise<void>
    themeBeforeOrca?: string | null
    /** Return a promise to hold a message back from main until it settles. */
    holdOutput?: (message: ClaudeProfileSettingsSessionOutput) => Promise<void> | undefined
  } = {}
): InProcessSettingsSessions {
  const sessions: InProcessSettingsSessions = {
    opened: 0,
    synced: [],
    open: async (data) => {
      sessions.opened++
      const listeners: ((message: ClaudeProfileSettingsSessionOutput) => void)[] = []
      const deliveries: Promise<void>[] = []
      const session = new ClaudeProfileSettingsSession(data, {
        post: (message) => {
          if (message.type === 'account') {
            sessions.synced.push(message.accountId)
          }
          const copy = structuredClone(message)
          deliveries.push(
            Promise.all([
              options.holdOutput?.(copy),
              new Promise((resolve) => setImmediate(resolve))
            ]).then(() => listeners.forEach((listener) => listener(copy)))
          )
        },
        readThemeBeforeOrca: async () => {
          await options.beforeRead?.()
          return options.themeBeforeOrca
        }
      })
      // As between threads, messages posted before exit arrive before it.
      const exited = session.run().then(async () => {
        await Promise.all(deliveries)
      })
      return {
        post: (message) => {
          const copy = structuredClone(message)
          setImmediate(() => session.receive(copy))
        },
        onMessage: (listener) => listeners.push(listener),
        terminate: () => session.receive({ type: 'close' }),
        exited
      }
    }
  }
  return sessions
}

/**
 * Account setup stand-in: history and shared files are skipped, and its settings step runs the
 * worker's real code in this process through the same writer-turn handshake. `beforeRead` runs
 * once the turn is granted, before the System file is read; `afterStep` holds the rest of setup.
 */
export function inProcessSetup(
  options: {
    beforeRead?: () => Promise<void>
    afterStep?: () => Promise<void>
    themeBeforeOrca?: string | null
  } = {}
): typeof runClaudeProfileSetupInWorker & { starts: number } {
  const run = async (
    job: Parameters<typeof runClaudeProfileSetupInWorker>[0],
    turn: Parameters<typeof runClaudeProfileSetupInWorker>[1]
  ): Promise<ClaudeProfileSetupReport> => {
    run.starts++
    const marker = claudeProfileMarkerPath(job.profile)
    const firstSetup = !existsSync(marker) || !existsSync(job.profile.home)
    mkdirSync(job.profile.home, { recursive: true })
    const finished = Promise.withResolvers<void>()
    let report: ClaudeProfileReport | null = null
    if ((await turn.request(firstSetup, finished.promise)) === 'go') {
      await options.beforeRead?.()
      const data = { ...job, claudeVersion: undefined }
      const source = await readClaudeProfileSettingsSource(
        data,
        async () => options.themeBeforeOrca
      )
      report = await syncClaudeProfileAccountSettings(data, job.profile, source, null, {
        inSetup: true
      })
    }
    finished.resolve()
    turn.done(report)
    await options.afterStep?.()
    if (firstSetup) {
      const { accountId } = job.profile
      writeFileSync(marker, JSON.stringify({ version: 1, accountId, runtime: 'host' }))
    }
    return {
      outcome: 'prepared',
      surfaces: report?.surfaces ?? {},
      warnings: report?.warnings ?? []
    }
  }
  run.starts = 0
  return run
}
