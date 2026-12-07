// A share whose host is also a server paired on this computer stays live in the catalog with
// `hidden: true` so open surfaces, ownership, federation and phones keep working while display and
// mirror lists show only the paired server.
import type { SharedBotHostsState } from '../../../shared/bots/shared-bot-hosts'
import { hasCanonicalHostKey } from '../../../shared/remote-runtime/host-catalog/runtime-environment-host-key-match'
import { sharedBotHostKey, type SharedBotHostEntry } from './shared-bot-host-store'
import { SharedBotHosts, type SharedBotHostsDeps } from './shared-bot-hosts'

export type PairedSharedBotHostsDeps = SharedBotHostsDeps & {
  /** Canonical host keys of the servers paired on this computer. */
  pairedHostKeys?: () => ReadonlySet<string>
  /** Settles once `pairedHostKeys` was first read, before any share is listed. */
  pairedHostKeysReady?: () => Promise<void>
  onStart?: () => void
  onStop?: () => void
}

export class PairedSharedBotHosts extends SharedBotHosts {
  private keysLoaded: Promise<void> | null = null

  constructor(private readonly paired: PairedSharedBotHostsDeps) {
    super(paired)
  }

  override ready(): Promise<void> {
    return (this.keysLoaded ??= Promise.all([
      super.ready(),
      this.paired.pairedHostKeysReady?.().catch(() => {})
    ]).then(() => {}))
  }

  override start(before?: Promise<unknown>): void {
    this.paired.onStart?.()
    super.start(before)
  }

  override stop(): void {
    this.paired.onStop?.()
    super.stop()
  }

  override state(): SharedBotHostsState {
    const state = super.state()
    const keys = this.paired.pairedHostKeys?.()
    return {
      ...state,
      requests: state.requests?.filter(
        (request) => !hasCanonicalHostKey(keys, this.shares?.get(request.shareId)?.hostKey)
      )
    }
  }

  override views(): SharedBotHostsState['hosts'] {
    const keys = this.paired.pairedHostKeys?.()
    return super.views().map((view) => {
      const entry = this.store.get(view.shareId)
      return entry && this.hidden(entry, keys) ? { ...view, hidden: true as const } : view
    })
  }

  override listed(withHidden = false): SharedBotHostEntry[] {
    const kept = super.listed()
    return withHidden ? kept : kept.filter((entry) => !this.hidden(entry))
  }

  private hidden(entry: SharedBotHostEntry, keys = this.paired.pairedHostKeys?.()): boolean {
    const hostKey = sharedBotHostKey(entry) ?? this.shares?.get(entry.shareId)?.hostKey
    return hasCanonicalHostKey(keys, hostKey)
  }

  /** Re-publishes after this computer's paired servers change. */
  async pairedHostKeysChanged(): Promise<void> {
    await this.ready()
    if (this.stopped) {
      return
    }
    this.publish()
  }
}
