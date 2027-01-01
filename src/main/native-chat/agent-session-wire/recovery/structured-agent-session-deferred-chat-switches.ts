import type {
  AutomaticAccountSwitchCut as Cut,
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider
} from '../../../providers/accounts/automatic-switch-adapter'
import { switchVerdictCutKey } from './structured-agent-session-switch-eligibility'

/** Keep a quota stop out of ordinary backoff while the account is pinned by a move. */
export class DeferredChatSwitches {
  private readonly pending = new Set<string>()

  constructor(
    private readonly wake: (id: string) => void,
    private readonly warn: (error: unknown) => void
  ) {}

  has(cut: Cut) {
    return this.pending.has(switchVerdictCutKey(cut.id, cut.cut))
  }

  defer(
    cuts: readonly Cut[],
    drained: Promise<boolean>,
    deferred: Set<string>,
    current: (cut: Cut) => boolean
  ) {
    for (const cut of cuts) {
      const key = switchVerdictCutKey(cut.id, cut.cut)
      deferred.add(key)
      if (this.pending.has(key)) {
        continue
      }
      this.pending.add(key)
      void drained
        .then((running) => {
          this.pending.delete(key)
          if (running && current(cut)) {
            this.wake(cut.id)
          }
        })
        .catch(this.warn)
    }
  }
}

/** One batch per adapter: agents that share an account pool (OpenCode and OpenCode 2) map to one
 *  adapter, so their cuts are decided together and one limit can't rotate past another's choice. */
export function switchBatches(
  adapters: ReadonlyMap<AutomaticSwitchProvider, AutomaticSwitchAdapter>,
  cuts: ReadonlyMap<AutomaticSwitchProvider, readonly Cut[]>
) {
  const batches = new Map<AutomaticSwitchAdapter, Cut[]>()
  for (const [key, adapter] of adapters) {
    batches.set(adapter, [...(batches.get(adapter) ?? []), ...(cuts.get(key) ?? [])])
  }
  return [...batches].map(([adapter, list]) => ({
    provider: adapter.provider,
    adapter,
    cuts: list
  }))
}
