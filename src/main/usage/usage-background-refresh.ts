import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { UsageProviderKey } from '../../shared/backend/backend-service-contract'

const INTERVAL_MS = 15 * 60_000
const REPORTS: Record<UsageProviderKey, string> = {
  claudeUsage: 'orca-claude-usage.json',
  codexUsage: 'orca-codex-usage.json',
  openCodeUsage: 'orca-opencode-usage.json',
  museUsage: 'orca-muse-usage.json'
}

export class UsageBackgroundRefresh {
  private timer: ReturnType<typeof setTimeout> | undefined
  private running: Promise<void> | undefined
  private stopped = false
  private readonly disabledReports = new Map<string, string>()

  constructor(
    private readonly userDataPath: string,
    private readonly invoke: (method: string, params: unknown) => Promise<unknown>
  ) {
    this.schedule()
  }

  sweep(): Promise<void> {
    if (this.stopped) {
      return Promise.resolve()
    }
    this.running ??= Promise.resolve()
      .then(() => this.refreshEnabledProviders())
      .finally(() => {
        this.running = undefined
      })
    return this.running
  }

  stop(): void {
    this.stopped = true
    clearTimeout(this.timer)
    this.timer = undefined
  }

  private schedule(): void {
    if (this.stopped) {
      return
    }
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.sweep().finally(() => this.schedule())
    }, INTERVAL_MS)
    this.timer.unref()
  }

  private async refreshEnabledProviders(): Promise<void> {
    for (const [provider, file] of Object.entries(REPORTS)) {
      if (this.stopped) {
        return
      }
      try {
        const info = await stat(join(this.userDataPath, file))
        if (this.stopped) {
          return
        }
        const fingerprint = `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`
        // Disabled, unchanged reports must not keep the idle utility process alive.
        if (this.disabledReports.get(provider) === fingerprint) {
          continue
        }
        const state = await this.invoke(`${provider}:getScanState`, undefined)
        if (this.stopped) {
          return
        }
        if (typeof state !== 'object' || state === null || !('enabled' in state)) {
          continue
        }
        if (state.enabled === false) {
          this.disabledReports.set(provider, fingerprint)
        } else if (state.enabled === true) {
          this.disabledReports.delete(provider)
          await this.invoke(`${provider}:refresh`, { force: false })
        }
      } catch {
        // Transient filesystem/service failures retry on the next host-owned sweep.
      }
    }
  }
}
