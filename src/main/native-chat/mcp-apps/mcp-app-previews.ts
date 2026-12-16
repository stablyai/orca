import { BoundedMap } from '../../../shared/collections/bounded-map'
import { randomUUID } from 'node:crypto'
import type {
  AgentJournalMcpApp,
  McpAppToolResult
} from '../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import { finishMcpAppSnapshot } from './mcp-app-snapshot'
type Capture = Promise<AgentJournalMcpApp | null>
type Preview = {
  child: boolean
  terminal?: AgentJournalMcpApp
  capture: Capture
  app?: AgentJournalMcpApp
  attach: (app: AgentJournalMcpApp, previous?: string) => void
}

// The original snapshot stays readable even when storing the final result failed.
export function cancelledMcpApp(app: AgentJournalMcpApp): AgentJournalMcpApp {
  return { ...app, cancelled: true, revision: randomUUID() }
}

// The completed row must wake readers even when the journal refuses the later snapshot rewrite.
const completions = new BoundedMap<string, Capture>({ maxEntries: 256 })

export async function resolveMcpAppCompletion(
  app: AgentJournalMcpApp
): Promise<AgentJournalMcpApp> {
  if (!app.cancelled || !app.revision) {
    return app
  }
  const result = await completions.get(app.revision)
  return result && result.viewId === app.viewId && result.documentPath === app.documentPath
    ? result
    : app
}

/** A completion takes ownership synchronously, before a delayed preview can rewrite its row. */
export class McpAppPreviews {
  private readonly entries = new Map<string, Preview>()
  current(key: string): AgentJournalMcpApp | undefined {
    return this.entries.get(key)?.app
  }
  completing(key: string): AgentJournalMcpApp | undefined {
    const preview = this.entries.get(key)
    if (!preview?.app) {
      return undefined
    }
    return (preview.terminal ??= cancelledMcpApp(preview.app))
  }

  start(
    key: string,
    run: () => Capture,
    attach: (app: AgentJournalMcpApp, previous?: string) => void,
    child = false
  ): void {
    let entry = this.entries.get(key)
    if (!entry) {
      entry = { child, capture: run().catch(() => null), attach }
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
      preview.attach(cancelledMcpApp(preview.app), preview.app.revision)
    }
  }
  cancelAll(scope: 'root' | 'session' = 'session'): void {
    for (const [key, preview] of this.entries) {
      if (scope === 'session' || !preview.child) {
        this.cancel(key)
      }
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
    const revision = preview.terminal?.revision
    const completion = preview.capture.then(async (app) => {
      if (!app) {
        return fallback()
      }
      const finished = await finishMcpAppSnapshot(app, result, cancelled).catch(() => null)
      if (!finished) {
        return preview.terminal ?? cancelledMcpApp(app)
      }
      return revision ? { ...finished, revision } : finished
    })
    if (revision) {
      completions.set(revision, completion)
    }
    return completion
  }
}
