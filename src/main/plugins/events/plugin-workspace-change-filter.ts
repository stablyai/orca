import { canonicalJson } from '#shared/json/canonical-json'
import type { PluginHostCallOutcome } from '#shared/plugins/frames/plugin-protocol'

/**
 * Decides which subscribers hear a `workspace.changed`. The watcher sends the whole context after
 * every check, even when nothing a subscriber can see changed, so each subscriber is told only of
 * a context it may not hold yet. A plugin then never learns of a change it cannot see, such as a
 * session id its grants hide.
 * Why: one record per subscriber, not one shared last context. A subscriber that starts from a
 * fresh read can hold a context that was never sent as an event, and it must still hear a quick
 * switch back to the context the others hold.
 */
export class PluginWorkspaceChangeFilter {
  // The signature of the context every handler of a subscriber holds, or null when its handlers
  // may hold different ones. No entry: Orca has told it nothing and it has read nothing.
  private readonly held = new Map<string, string | null>()
  // What each subscriber held before its last send, put back when that send fails.
  private readonly heldBeforeSend = new Map<string, string | null | undefined>()

  /**
   * Whether to send `payload` to `subscriber`; if so, every handler of it then holds `payload`.
   * `previous` is the subscriber's view of the watcher's previous read, when there was one.
   */
  admit(subscriber: string, payload: unknown, previous?: unknown): boolean {
    const signature = canonicalJson(payload)
    const held = this.held.get(subscriber)
    if (held === signature) {
      return false
    }
    // Why: a subscriber Orca has told nothing, such as a worker that never ran, holds no context
    // that could go stale, so it is woken only by a check that changed what it can see. Without a
    // previous read that is unknown, so the first check wakes none: a hidden change would reach it
    // as timing.
    if (held === undefined && (previous === undefined || canonicalJson(previous) === signature)) {
      return false
    }
    this.record(subscriber, signature)
    return true
  }

  /** Every handler of `subscriber` got `payload` outside a checked event: a replay or a dev emit. */
  sent(subscriber: string, payload: unknown): void {
    this.record(subscriber, canonicalJson(payload))
  }

  /** `subscriber` read `payload` itself; one of its handlers may start from it. */
  read(subscriber: string, payload: unknown): void {
    const signature = canonicalJson(payload)
    const held = this.held.get(subscriber)
    if (held === undefined) {
      this.held.set(subscriber, signature)
    } else if (held !== signature) {
      this.held.set(subscriber, null)
    }
  }

  /**
   * Delivery of `payload` to `subscriber` failed, so it still holds what it held before.
   * Why only on a match: a newer record means a later delivery or read already overtook this one.
   */
  undelivered(subscriber: string, payload: unknown): void {
    if (this.held.get(subscriber) !== canonicalJson(payload)) {
      return
    }
    const before = this.heldBeforeSend.get(subscriber)
    if (before === undefined) {
      this.held.delete(subscriber)
    } else {
      this.held.set(subscriber, before)
    }
    this.heldBeforeSend.delete(subscriber)
  }

  /** `subscriber` holds nothing now, such as a worker that stopped. */
  forget(subscriber: string): void {
    this.held.delete(subscriber)
    this.heldBeforeSend.delete(subscriber)
  }

  private record(subscriber: string, signature: string): void {
    this.heldBeforeSend.set(subscriber, this.held.get(subscriber))
    this.held.set(subscriber, signature)
  }
}

/**
 * Wraps a worker's host calls so the filter learns each context a worker reads.
 * Why: a worker handler starts from its own `workspace.readContext` call, which main sees only
 * here.
 */
export function noteWorkspaceContextReads<Rest extends unknown[]>(
  call: (pluginKey: string, method: string, ...rest: Rest) => Promise<PluginHostCallOutcome>,
  filter: Pick<PluginWorkspaceChangeFilter, 'read'>
): (pluginKey: string, method: string, ...rest: Rest) => Promise<PluginHostCallOutcome> {
  return async (pluginKey, method, ...rest) => {
    const outcome = await call(pluginKey, method, ...rest)
    if (method === 'workspace.readContext' && outcome.ok) {
      filter.read(pluginKey, { context: outcome.value })
    }
    return outcome
  }
}
