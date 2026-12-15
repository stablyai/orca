import type { ExternalConversationHost } from './external-conversation-host'

/** A local bridge's (Telegram, Feishu, iMessage) host for `seam.watch`: the bridge routes or masks
 *  each prompt by who raised it, as a cloud whose hello lists prompts.audience does. */
export function asLocalBridge(host: ExternalConversationHost): ExternalConversationHost {
  return { ...host, localBridge: true }
}

/** Counts local bridges' watches: while one watches, prompts of turns its conversation didn't ask
 *  for (worker mail, Orca-typed) are told too, with or without an Orca Cloud connection. */
export class LocalBridgeWatches {
  private count = 0

  get any(): boolean {
    return this.count > 0
  }

  /** Counted before `start` reads the watch's snapshot, until the watch is released. */
  watch(host: ExternalConversationHost, start: () => () => void): () => void {
    if (!host.localBridge) {
      return start()
    }
    this.count += 1
    let release: (() => void) | null = null
    try {
      release = start()
    } finally {
      if (!release) {
        this.count -= 1
      }
    }
    return () => {
      if (release) {
        this.count -= 1
        release()
        release = null
      }
    }
  }
}
