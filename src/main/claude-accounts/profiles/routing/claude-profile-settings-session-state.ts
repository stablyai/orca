import type { ClaudeProfileDescriptor } from '../claude-profile-paths'
import type {
  ClaudeProfileSettingsSessionData,
  ClaudeProfileSettingsSessionInput
} from '../setup/claude-profile-settings-session'
import type { ClaudeProfileSettingsSessionHandle } from '../setup/claude-profile-setup-worker'
import type { ClaudeProfileSettingsPropagationDeps } from './claude-profile-settings-propagation'

export type DirtyClaudeSettingsAccount = {
  profile: ClaudeProfileDescriptor
  sourceVersion: number
}

type AccountWrite = {
  entry: DirtyClaudeSettingsAccount
  seq: number
  done: PromiseWithResolvers<void>
}

/** Main's ownership of the live worker and its one dispatched account write. */
export class ClaudeProfileSettingsWriterSession {
  readonly abort = new AbortController()
  closing = false
  writing = false
  active?: AccountWrite
  private consecutiveLaunches = 0
  private stall?: ReturnType<typeof setTimeout>

  constructor(
    readonly handle: ClaudeProfileSettingsSessionHandle,
    /** The hooks setting the worker was opened with; it installs hooks only if this was on. */
    readonly hooks: boolean,
    private readonly stallMs = 60_000
  ) {}

  /** Give a waiting save every fourth turn without making a launch wait behind the full pass. */
  chooseLaunch(launchId: string | undefined, backgroundId: string | undefined): string | undefined {
    const backgroundWaiting = backgroundId !== undefined
    const selectLaunch =
      launchId !== undefined && (!backgroundWaiting || this.consecutiveLaunches < 3)
    this.consecutiveLaunches = selectLaunch && backgroundWaiting ? this.consecutiveLaunches + 1 : 0
    return selectLaunch ? launchId : undefined
  }

  write(entry: DirtyClaudeSettingsAccount, seq: number, priority: boolean): Promise<void> {
    const done = Promise.withResolvers<void>()
    this.active = { entry, seq, done }
    this.armStall()
    this.post({
      type: 'sync',
      seq,
      profile: entry.profile,
      sourceVersion: entry.sourceVersion,
      priority
    })
    return done.promise
  }

  finishWrite(): void {
    this.active?.done.resolve()
    this.active = undefined
    if (!this.closing) {
      this.clearStall()
    }
  }

  /**
   * Hooks removed or declined (or turned on) mid-pass: this worker takes no further account; the
   * next session opens with the current setting and takes the accounts still queued.
   */
  closeIfHooksChanged(hooks: boolean): boolean {
    if (hooks === this.hooks) {
      return false
    }
    this.close()
    return true
  }

  close(): void {
    if (this.closing) {
      return
    }
    this.closing = true
    this.abort.abort()
    this.armStall()
    this.post({ type: 'close' })
  }

  exited(): void {
    this.clearStall()
    this.abort.abort()
  }

  terminate(): void {
    this.closing = true
    this.abort.abort()
    this.handle.terminate()
  }

  private post(message: ClaudeProfileSettingsSessionInput): void {
    try {
      this.handle.post(message)
    } catch (error) {
      this.terminate()
      console.warn('[claude-profile] Could not send account settings message:', error)
    }
  }

  private armStall(): void {
    this.clearStall()
    this.stall = setTimeout(() => {
      console.warn('[claude-profile] Account settings sync stalled; stopping its worker')
      this.terminate()
    }, this.stallMs)
    this.stall.unref?.()
  }

  private clearStall(): void {
    clearTimeout(this.stall)
    this.stall = undefined
  }
}

/** What one worker session shares, with the hooks setting read as it opens. */
export async function claudeProfileSettingsSessionData(
  deps: ClaudeProfileSettingsPropagationDeps
): Promise<ClaudeProfileSettingsSessionData> {
  const hooks = deps.hooksEnabled()
  return {
    dataRoot: deps.dataRoot,
    userHome: deps.userHome(),
    userConfigDir: deps.userConfigDir(),
    hooks,
    claudeVersion: hooks ? await deps.claudeVersion().catch(() => undefined) : undefined
  }
}
