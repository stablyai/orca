import { powerSaveBlocker } from 'electron'

export type AwakeBlockerType = 'prevent-app-suspension' | 'prevent-display-sleep'

export type PowerSaveBlocker = {
  start: (type: AwakeBlockerType) => number
  stop: (id: number) => void
  isStarted: (id: number) => boolean
}

/** Electron's powerSaveBlocker for Keep computer awake; start() reports whether it is really held. */
export class ElectronAwakeBlocker {
  private held: { id: number; type: AwakeBlockerType } | null = null

  constructor(
    private readonly logger: Pick<Console, 'warn'>,
    private readonly blocker: PowerSaveBlocker = powerSaveBlocker
  ) {}

  start(type: AwakeBlockerType, details: Record<string, unknown>): boolean {
    if (this.held && this.held.type !== type) {
      this.stop({ ...details, reason: 'type-change' })
    }
    if (this.reconcile('start-reconcile')) {
      return true
    }
    try {
      this.held = { id: this.blocker.start(type), type }
      return this.reconcile('post-start')
    } catch (error) {
      this.logger.warn('[agent-awake] failed to start blocker', { ...details, error })
      return false
    }
  }

  stop(details: Record<string, unknown>): void {
    if (!this.held) {
      return
    }
    const { id } = this.held
    try {
      this.blocker.stop(id)
    } catch (error) {
      this.logger.warn('[agent-awake] failed to stop blocker', { ...details, blockerId: id, error })
    }
    this.reconcile('post-stop')
  }

  private reconcile(reason: string): boolean {
    if (!this.held) {
      return false
    }
    const { id } = this.held
    try {
      const isStarted = this.blocker.isStarted(id)
      if (!isStarted) {
        this.held = null
      }
      return isStarted
    } catch (error) {
      this.logger.warn('[agent-awake] failed to reconcile blocker', {
        reason,
        blockerId: id,
        error
      })
      return true
    }
  }
}
