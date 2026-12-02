import {
  ClaudeProfileSettingsSession,
  type ClaudeProfileSettingsSessionData,
  type ClaudeProfileSettingsSessionOutput
} from './claude-profile-settings-session'
import type { ClaudeProfileSettingsSessionHandle } from './claude-profile-setup-worker'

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
