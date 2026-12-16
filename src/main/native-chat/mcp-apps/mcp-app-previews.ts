import type {
  AgentJournalMcpApp,
  McpAppToolResult
} from '../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import { finishMcpAppSnapshot } from './mcp-app-snapshot'
type Capture = Promise<AgentJournalMcpApp | null>
type Preview = { capture: Capture; app?: AgentJournalMcpApp }

/** A completion takes ownership synchronously, before a delayed preview can rewrite its row. */
export class McpAppPreviews {
  private readonly entries = new Map<string, Preview>()
  current(key: string): AgentJournalMcpApp | undefined {
    return this.entries.get(key)?.app
  }
  start(key: string, run: () => Capture, attach: (app: AgentJournalMcpApp) => void): void {
    let entry = this.entries.get(key)
    if (!entry) {
      entry = { capture: run().catch(() => null) }
      this.entries.set(key, entry)
      for (const oldest of this.entries.keys()) {
        if (this.entries.size <= 256) {
          break
        }
        this.entries.delete(oldest)
      }
    }
    const active = entry
    void entry.capture
      .then((app) => {
        if (!app || this.entries.get(key) !== active) {
          return
        }
        active.app = app
        attach(app)
      })
      .catch(() => {})
  }
  finish(
    key: string,
    result: McpAppToolResult | null,
    cancelled: string | undefined,
    fallback: () => Capture
  ): Capture {
    const preview = this.entries.get(key)
    this.entries.delete(key)
    if (!preview) {
      return fallback()
    }
    return preview.capture.then(async (app) =>
      app ? await finishMcpAppSnapshot(app, result, cancelled) : fallback()
    )
  }
}
