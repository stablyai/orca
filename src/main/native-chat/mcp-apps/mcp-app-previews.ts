import { randomUUID } from 'node:crypto'
import type {
  AgentJournalMcpApp,
  McpAppToolResult
} from '../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import { finishMcpAppSnapshot } from './mcp-app-snapshot'
type Capture = Promise<AgentJournalMcpApp | null>
type Preview = {
  capture: Capture
  app?: AgentJournalMcpApp
  attach: (app: AgentJournalMcpApp) => void
}

// The original snapshot stays readable even when storing the final result failed.
export function cancelledMcpApp(app: AgentJournalMcpApp): AgentJournalMcpApp {
  return { ...app, cancelled: true, revision: randomUUID() }
}

/** A completion takes ownership synchronously, before a delayed preview can rewrite its row. */
export class McpAppPreviews {
  private readonly entries = new Map<string, Preview>()
  current(key: string): AgentJournalMcpApp | undefined {
    return this.entries.get(key)?.app
  }
  start(key: string, run: () => Capture, attach: (app: AgentJournalMcpApp) => void): void {
    let entry = this.entries.get(key)
    if (!entry) {
      entry = { capture: run().catch(() => null), attach }
      this.entries.set(key, entry)
      for (const oldest of this.entries.keys()) {
        if (this.entries.size <= 256) {
          break
        }
        this.cancel(oldest)
      }
    }
    entry.attach = attach
    const active = entry
    void entry.capture
      .then((app) => {
        if (!app || this.entries.get(key) !== active || active.attach !== attach) {
          return
        }
        active.app = app
        attach(app)
      })
      .catch(() => {})
  }
  forget(key: string): void {
    this.entries.delete(key)
  }
  private cancel(key: string): void {
    const preview = this.entries.get(key)
    this.forget(key)
    if (preview?.app) {
      preview.attach(cancelledMcpApp(preview.app))
    }
  }
  cancelAll(): void {
    for (const key of this.entries.keys()) {
      this.cancel(key)
    }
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
    return preview.capture.then(async (app) => {
      if (!app) {
        return fallback()
      }
      const finished = await finishMcpAppSnapshot(app, result, cancelled).catch(() => null)
      return finished ?? cancelledMcpApp(app)
    })
  }
}
