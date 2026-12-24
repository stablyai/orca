import type { PluginPanelPush } from '../../../shared/plugins/workers/plugin-panel-bridge-protocol'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'

/** How long a chat link's reveal waits for its panel to open. */
const PENDING_REVEAL_MS = 15_000
/** When a newly opened panel that asks its worker nothing gets its reveal anyway. */
const REVEAL_FALLBACK_MS = 2_000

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
}

/** Chat link reveals (`orca.chatLinks.onReveal`) for a plugin's panels, held until one can hear it. */
export class PluginPanelReveals {
  // By `<owner> <pluginKey> <panel>`: asked for before the panel was open.
  private readonly pending = new Map<string, { payload: unknown; at: number; revision: string }>()
  // By panel session: held until the page shows it runs (its first request or subscribe).
  private readonly owed = new Map<string, unknown>()

  constructor(
    private readonly channels: ReadonlyMap<string, RevealChannel>,
    private readonly now: () => number,
    /** The approved revision of a plugin now, or null when it is gone. */
    private readonly revisionOf: (pluginKey: string) => string | null
  ) {}

  /** Now to an open panel, else once one opens. A custom editor sharing the id never gets it. */
  reveal(target: PluginPanelRevealTarget, payload: unknown): void {
    if (this.revisionOf(target.pluginKey) !== target.revision) {
      return
    }
    let delivered = false
    for (const [sessionId, channel] of this.channels) {
      if (
        channel.surface !== 'panel' ||
        channel.ownerKey !== target.ownerKey ||
        channel.pluginKey !== target.pluginKey ||
        channel.contributionId !== target.panelId
      ) {
        continue
      }
      delivered = true
      // Why replace: its page is not listening yet, and the older owed reveal must not land last.
      if (this.owed.has(sessionId)) {
        this.owed.set(sessionId, payload ?? null)
      } else {
        channel.deliver({ kind: 'reveal', payload: payload ?? null })
      }
    }
    if (!delivered) {
      this.pending.set(pendingKey(target.ownerKey, target.pluginKey, target.panelId), {
        payload: payload ?? null,
        at: this.now(),
        revision: target.revision
      })
    }
  }

  /** A panel's channel opened; its page's script has not run yet, so a push now would be lost. */
  opened(
    sessionId: string,
    ownerKey: string | undefined,
    pluginKey: string,
    contributionId: string
  ): void {
    if (ownerKey === undefined) {
      return
    }
    const key = pendingKey(ownerKey, pluginKey, contributionId)
    const reveal = this.pending.get(key)
    if (!reveal) {
      return
    }
    this.pending.delete(key)
    // Why the revision: a reload into a changed plugin must not get the old worker's entry data.
    if (
      this.now() - reveal.at < PENDING_REVEAL_MS &&
      this.revisionOf(pluginKey) === reveal.revision
    ) {
      this.owed.set(sessionId, reveal.payload)
      setTimeout(() => this.heard(sessionId), REVEAL_FALLBACK_MS)
    }
  }

  /** The panel's page called the host, so it listens now. */
  heard(sessionId: string): void {
    if (!this.owed.has(sessionId)) {
      return
    }
    const payload = this.owed.get(sessionId)
    this.owed.delete(sessionId)
    this.channels.get(sessionId)?.deliver({ kind: 'reveal', payload: payload ?? null })
  }

  closed(sessionId: string): void {
    this.owed.delete(sessionId)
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
