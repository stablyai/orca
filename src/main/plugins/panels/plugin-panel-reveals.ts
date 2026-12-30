import type { PluginPanelPush } from '#shared/plugins/workers/plugin-panel-bridge-protocol'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'

/** How long a chat link's reveal waits for its panel to open. */
const PENDING_REVEAL_MS = 15_000

type RevealChannel = {
  /** The renderer that opened the panel; a reveal goes only to the window whose chat asked. */
  ownerKey?: string
  pluginKey: string
  contributionId: string
  surface: 'panel' | 'editor'
  deliver: (push: PluginPanelPush) => void
}

/** Who a reveal is for: the clicking window's panel, of the plugin revision whose worker answered. */
export type PluginPanelRevealTarget = {
  ownerKey: string
  pluginKey: string
  panelId: string
  revision: string
  /** Aborted once the clicking window's document is gone: the next one must not get its entry. */
  document?: AbortSignal
}

export type PluginPanelRevealRefusal = {
  code: 'cancelled' | 'rate_limited' | 'too_large'
  reason: string
}

/**
 * Chat link reveals (`orca.chatLinks.onReveal`) for a plugin's panels, held until the panel's
 * channel opens. The renderer holds a delivered one until the frame has loaded.
 */
export class PluginPanelReveals {
  // By `<owner> <pluginKey> <panel>`: asked for before the panel was open.
  private readonly pending = new Map<
    string,
    { payload: unknown; revision: string; expiry: ReturnType<typeof setTimeout> }
  >()

  constructor(
    private readonly channels: ReadonlyMap<string, RevealChannel>,
    /** The approved revision of a plugin now, or null when it is gone. */
    private readonly revisionOf: (pluginKey: string) => string | null
  ) {}

  /** Now to an open panel, else once one opens. A custom editor sharing the id never gets it. */
  reveal(target: PluginPanelRevealTarget, payload: unknown): PluginPanelRevealRefusal | null {
    if (this.revisionOf(target.pluginKey) !== target.revision) {
      return { code: 'cancelled', reason: 'the plugin changed' }
    }
    const key = pendingKey(target.ownerKey, target.pluginKey, target.panelId)
    this.take(key)
    let delivered = false
    for (const channel of this.channels.values()) {
      if (
        channel.surface !== 'panel' ||
        channel.ownerKey !== target.ownerKey ||
        channel.pluginKey !== target.pluginKey ||
        channel.contributionId !== target.panelId
      ) {
        continue
      }
      delivered = true
      channel.deliver({ kind: 'reveal', payload: payload ?? null })
    }
    if (!delivered) {
      this.pending.set(key, {
        payload: payload ?? null,
        revision: target.revision,
        expiry: setTimeout(() => this.pending.delete(key), PENDING_REVEAL_MS)
      })
    }
    return null
  }

  /** A panel's channel opened. */
  opened(
    sessionId: string,
    ownerKey: string | undefined,
    pluginKey: string,
    contributionId: string
  ): void {
    if (ownerKey === undefined) {
      return
    }
    const reveal = this.take(pendingKey(ownerKey, pluginKey, contributionId))
    // Why the revision: a reload into a changed plugin must not get the old worker's entry data.
    if (reveal && this.revisionOf(pluginKey) === reveal.revision) {
      this.channels.get(sessionId)?.deliver({ kind: 'reveal', payload: reveal.payload })
    }
  }

  /** The window reloaded or went away: its clicks mean nothing to the document that follows. */
  drop(ownerKey: string): void {
    for (const key of this.pending.keys()) {
      if (key.startsWith(`${ownerKey}\u0000`)) {
        this.take(key)
      }
    }
  }

  private take(key: string): { payload: unknown; revision: string } | undefined {
    const reveal = this.pending.get(key)
    clearTimeout(reveal?.expiry)
    this.pending.delete(key)
    return reveal
  }
}

/** The same folder and manifest the panel sessions check, so a reveal follows their notion of current. */
export function pluginRevealRevision(
  plugin: Pick<ValidDiscoveredPlugin, 'rootDir' | 'manifest'>
): string {
  return `${plugin.rootDir}\u0000${JSON.stringify(plugin.manifest)}`
}

function pendingKey(ownerKey: string, pluginKey: string, panelId: string): string {
  return `${ownerKey}\u0000${pluginKey}\u0000${panelId}`
}
