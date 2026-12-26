/** The WSL host statuses the UI reads, published as each changes, and who hears every change. */
import { clearRuntimeEnvironmentContactLoss } from '../../ipc/runtime-environments/status/runtime-environment-contact-loss'
import type { WslHostStatus } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-types'

const isStarting = ({ state }: WslHostStatus): boolean =>
  state === 'connecting' || state === 'reconnecting'

export class WslHostStatusBoard {
  private readonly statuses = new Map<string, WslHostStatus>()
  private readonly userStarts = new Set<string>()
  private readonly failedUserStarts = new Set<string>()
  private readonly listeners = new Set<() => void>()

  constructor(private readonly publish: (status: WslHostStatus) => void) {}

  get(environmentId: string): WslHostStatus | undefined {
    return this.statuses.get(environmentId)
  }

  list(): WslHostStatus[] {
    return [...this.statuses.values()]
  }

  onChanged(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Runs a person's connect, whose progress every window shows as a start when the distro was stopped. */
  async duringUserStart(environmentId: string, connect: () => Promise<void>): Promise<void> {
    const before = this.get(environmentId)
    if (before?.state !== 'distro-stopped' && !before?.startFailedForUser) {
      return connect()
    }
    this.failedUserStarts.delete(environmentId)
    this.userStarts.add(environmentId)
    // A connect already running may publish nothing more until it ends.
    if (isStarting(before)) {
      this.set({ ...before, startFailedForUser: undefined })
    }
    try {
      await connect()
    } catch (error) {
      const stillWanted = this.userStarts.delete(environmentId)
      const status = this.get(environmentId)
      // Now, because its own failed status may come later or not at all.
      if (stillWanted && status && status.state !== 'ready' && status.state !== 'closed') {
        this.failedUserStarts.add(environmentId)
        this.set({ ...status, startingForUser: undefined })
      }
      throw error
    } finally {
      this.userStarts.delete(environmentId)
    }
  }

  /** The user disconnected the host: neither their start nor its failure is news any more. */
  endUserStart(environmentId: string): void {
    const started = this.userStarts.delete(environmentId)
    const failed = this.failedUserStarts.delete(environmentId)
    const status = this.get(environmentId)
    if (status && (started || failed)) {
      this.set({ ...status, startingForUser: undefined, startFailedForUser: undefined })
    }
  }

  set(update: WslHostStatus): void {
    const status = this.withUserStart(update)
    // A server that just came up starts clean: checks failed while it was down.
    if (status.state === 'ready' && this.get(status.environmentId)?.state !== 'ready') {
      clearRuntimeEnvironmentContactLoss(status.environmentId)
    }
    this.statuses.set(status.environmentId, status)
    this.publish(status)
    this.notify()
  }

  private withUserStart(update: WslHostStatus): WslHostStatus {
    const id = update.environmentId
    if (update.state === 'ready' || update.state === 'closed') {
      this.failedUserStarts.delete(id)
      return update
    }
    if (this.userStarts.has(id)) {
      if (isStarting(update)) {
        return { ...update, startingForUser: true }
      }
      if (update.state === 'failed') {
        this.failedUserStarts.add(id)
      }
    }
    return this.failedUserStarts.has(id) ? { ...update, startFailedForUser: true } : update
  }

  delete(environmentId: string): void {
    this.failedUserStarts.delete(environmentId)
    this.statuses.delete(environmentId)
    this.notify()
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener()
    }
  }
}
