import type { PluginPanelPush } from '../../../shared/plugins/workers/plugin-panel-bridge-protocol'

/** How long a chat link's reveal waits for its panel to open. */
const PENDING_REVEAL_MS = 15_000
/** When a newly opened panel that asks its worker nothing gets its reveal anyway. */
const REVEAL_FALLBACK_MS = 2_000

type RevealChannel = {
  pluginKey: string
  contributionId: string
  surface: 'panel' | 'editor'
  deliver: (push: PluginPanelPush) => void
}

/** Chat link reveals (`orca.chatLinks.onReveal`) for a plugin's panels, held until one can hear it. */
export class PluginPanelReveals {
  // By `<pluginKey> <panel>`: asked for before the panel was open.
  private readonly pending = new Map<string, { payload: unknown; at: number }>()
  // By panel session: held until the page shows it runs (its first request or subscribe).
  private readonly owed = new Map<string, unknown>()

  constructor(
    private readonly channels: ReadonlyMap<string, RevealChannel>,
    private readonly now: () => number
  ) {}

  /** Now to an open panel, else once one opens. A custom editor sharing the id never gets it. */
  reveal(pluginKey: string, panelId: string, payload: unknown): void {
    let delivered = false
    for (const [sessionId, channel] of this.channels) {
      if (
        channel.surface !== 'panel' ||
        channel.pluginKey !== pluginKey ||
        channel.contributionId !== panelId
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
      this.pending.set(`${pluginKey} ${panelId}`, { payload: payload ?? null, at: this.now() })
    }
  }

  /** A panel's channel opened; its page's script has not run yet, so a push now would be lost. */
  opened(sessionId: string, pluginKey: string, contributionId: string): void {
    const key = `${pluginKey} ${contributionId}`
    const reveal = this.pending.get(key)
    if (!reveal) {
      return
    }
    this.pending.delete(key)
    if (this.now() - reveal.at < PENDING_REVEAL_MS) {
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
