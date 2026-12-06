// A share whose host is also a server paired on this computer shows here as that paired server only:
// it leaves this computer's lists, while its link stays up for this computer's phones.
import type { SharedBotHostsState } from '../../../shared/bots/shared-bot-hosts'
import { hasCanonicalHostKey } from '../../../shared/remote-runtime/host-catalog/runtime-environment-host-key-match'
import { sharedBotHostKey, type SharedBotHostEntry } from './shared-bot-host-store'
import { SharedBotHosts, type SharedBotHostsDeps } from './shared-bot-hosts'

export type PairedSharedBotHostsDeps = SharedBotHostsDeps & {
  /** Canonical host keys of the servers paired on this computer. */
  pairedHostKeys?: () => ReadonlySet<string>
  /** Settles once `pairedHostKeys` was first read, before any share is listed. */
  pairedHostKeysReady?: () => Promise<void>
  retireStatusOwner?: (environmentId: string) => void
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

  override listed(withHidden = false): SharedBotHostEntry[] {
    const kept = super.listed()
    return withHidden ? kept : kept.filter((entry) => !this.hidden(entry))
  }

  private hidden(entry: SharedBotHostEntry, keys = this.paired.pairedHostKeys?.()): boolean {
    const hostKey = sharedBotHostKey(entry) ?? this.shares?.get(entry.shareId)?.hostKey
    return hasCanonicalHostKey(keys, hostKey)
  }

  /** The paired servers changed from `previous`: the window stops following a share now hidden. */
  async pairedHostKeysChanged(previous: ReadonlySet<string>): Promise<void> {
    await this.ready()
    if (this.stopped) {
      return
    }
    for (const entry of this.store.list()) {
      if (this.hidden(entry) && !this.hidden(entry, previous)) {
        this.paired.retireStatusOwner?.(entry.environmentId)
      }
    }
    this.publish()
  }
}
