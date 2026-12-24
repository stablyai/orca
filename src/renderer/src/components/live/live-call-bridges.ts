import type { LiveAgentBridge } from '#shared/live/live-agent-only-lane'

/** A mounted composer's way to its chat's agent, and into its own message box. */
export type LiveCallComposerBridge = LiveAgentBridge & {
  /** Puts words the call never sent into the message box; false when it cannot take them. */
  keepText(text: string): boolean
}

const bridges = new Map<string, () => LiveCallComposerBridge>()
// Words a call ended with while its composer was away, given back when it returns.
const keptText = new Map<string, string>()

export function registerLiveCallBridge(
  scopeKey: string,
  read: () => LiveCallComposerBridge
): () => void {
  bridges.set(scopeKey, read)
  const kept = keptText.get(scopeKey)
  if (kept && read().keepText(kept)) {
    keptText.delete(scopeKey)
  }
  return () => {
    if (bridges.get(scopeKey) === read) {
      bridges.delete(scopeKey)
    }
  }
}

export function liveCallBridge(scopeKey: string): LiveCallComposerBridge | null {
  return bridges.get(scopeKey)?.() ?? null
}

export function keepLiveCallText(scopeKey: string, text: string): void {
  if (!text.trim() || liveCallBridge(scopeKey)?.keepText(text)) {
    return
  }
  const earlier = keptText.get(scopeKey)
  keptText.set(scopeKey, earlier ? `${earlier} ${text}` : text)
}
