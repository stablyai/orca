/** The WSL host statuses the UI reads, published as each changes, and who hears every change. */
import { clearRuntimeEnvironmentContactLoss } from '../../ipc/runtime-environments/status/runtime-environment-contact-loss'
import type { WslHostStatus } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-types'

export class WslHostStatusBoard {
  private readonly statuses = new Map<string, WslHostStatus>()
  private readonly userStarts = new Set<string>()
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
    if (this.get(environmentId)?.state !== 'distro-stopped') {
      return connect()
    }
    this.userStarts.add(environmentId)
    try {
      await connect()
    } catch (error) {
      this.userStarts.delete(environmentId)
      const status = this.get(environmentId)
      // A failure that published no status of its own must not leave the start showing.
      if (status?.startingForUser) {
        this.set({ ...status, startingForUser: undefined })
      }
      throw error
    } finally {
      this.userStarts.delete(environmentId)
    }
  }

  set(update: WslHostStatus): void {
    const isStarting = update.state === 'connecting' || update.state === 'reconnecting'
    const status: WslHostStatus =
      isStarting && this.userStarts.has(update.environmentId)
        ? { ...update, startingForUser: true }
        : update
    // A server that just came up starts clean: checks failed while it was down.
    if (status.state === 'ready' && this.get(status.environmentId)?.state !== 'ready') {
      clearRuntimeEnvironmentContactLoss(status.environmentId)
    }
    this.statuses.set(status.environmentId, status)
    this.publish(status)
    this.notify()
  }

  delete(environmentId: string): void {
    this.statuses.delete(environmentId)
    this.notify()
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener()
    }
  }
}
