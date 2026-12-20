import { BoundedMap } from '../../../shared/collections/bounded-map'
import { randomUUID } from 'node:crypto'
import type {
  AgentJournalMcpApp,
  McpAppToolResult
} from '../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import { finishMcpAppSnapshot } from './mcp-app-snapshot'
type Capture = Promise<AgentJournalMcpApp | null>
type Target = Pick<AgentJournalMcpApp, 'server' | 'tool' | 'resourceUri'>

function sameTarget(a: Target, b: Target): boolean {
  return a.server === b.server && a.tool === b.tool && a.resourceUri === b.resourceUri
}

type Preview = {
  target?: Target
  child: boolean
  terminal?: AgentJournalMcpApp
  capture: Capture
  app?: AgentJournalMcpApp
  attach: (app: AgentJournalMcpApp, previous?: string) => void
}

// The original snapshot stays readable even when storing the final result failed.
export function cancelledMcpApp(app: AgentJournalMcpApp): AgentJournalMcpApp {
  const { previewState: _state, ...row } = app
  return { ...row, cancelled: true, revision: randomUUID() }
}

// The completed row must wake readers even when the journal refuses the later snapshot rewrite.
const running = new Set<string>()
const completions = new BoundedMap<string, Capture>({ maxEntries: 256 })

// A journal revision can be queued after capture. If the sink closes, no outcome may arrive.
const publishing = new Map<string, symbol>()
export function trackMcpAppPublication(viewId: string, hasBarrier = false) {
  const token = Symbol()
  publishing.set(viewId, token)
  const finish = () => {
    clearTimeout(timeout)
    if (publishing.get(viewId) === token) {
      publishing.delete(viewId)
    }
  }
  const timeout = hasBarrier ? undefined : setTimeout(finish, 30_000)
  timeout?.unref()
  return finish
}

export async function resolveMcpAppCompletion(
  app: AgentJournalMcpApp
): Promise<AgentJournalMcpApp> {
  if (!app.previewState || !app.revision) {
    return app
  }
  if (running.has(app.revision) || (app.viewId && publishing.has(app.viewId))) {
    return { ...app, previewState: 'running' }
  }
  const result = await completions.get(app.revision)
  // A successful result authorizes actions only once the journal publishes its own revision.
  // A refused rewrite leaves a readable, inert fallback even after alias eviction or restart.
  return result?.cancelled &&
    result.viewId === app.viewId &&
    result.documentPath === app.documentPath
    ? result
    : { ...app, previewState: 'unavailable' }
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
    return (preview.terminal ??= {
      ...preview.app,
      previewState: 'unavailable',
      revision: randomUUID()
    })
  }

  start(
    key: string,
    run: (current: () => boolean) => Capture,
    attach: (app: AgentJournalMcpApp, previous?: string) => void,
    child = false,
    target?: Target
  ): void {
    let entry = this.entries.get(key)
    if (entry && target && (!entry.target || !sameTarget(entry.target, target))) {
      this.forget(key)
      entry = undefined
    }
    if (!entry) {
      const capture = run(() => this.entries.get(key) === entry).catch(() => null)
      entry = { child, capture, attach, target }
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
        if (app.revision) {
          running.add(app.revision)
        }
        active.app = { ...app, previewState: 'running' }
        attach(active.app)
      })
      .catch(() => {})
  }
  forget(key: string): void {
    const revision = this.entries.get(key)?.app?.revision
    if (revision) {
      running.delete(revision)
    }
    this.entries.delete(key)
  }
  private cancel(key: string): void {
    const preview = this.entries.get(key)
    this.forget(key)
    if (preview?.app) {
      const cancelled = cancelledMcpApp(preview.app)
      if (preview.app.revision) {
        completions.set(preview.app.revision, Promise.resolve(cancelled))
      }
      preview.attach(cancelled, preview.app.revision)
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
    fallback: () => Capture,
    target?: Target
  ): Capture {
    const preview = this.entries.get(key)
    this.forget(key)
    if (!preview?.app) {
      return fallback()
    }
    const { previewState: _state, ...app } = preview.app
    if (target && !sameTarget(target, app)) {
      // Unmapped old revisions are immediately unavailable, even if recapture stalls.
      return fallback()
    }
    // Keep both readers alive until the same document has a definitive outcome.
    const revisions = [app.revision, preview.terminal?.revision]
    if (result && !result.isError && !cancelled) {
      for (const revision of revisions) {
        if (revision) {
          running.add(revision)
        }
      }
    }
    const completion = finishMcpAppSnapshot(app, result, cancelled)
      .finally(() => {
        for (const revision of revisions) {
          if (revision) {
            running.delete(revision)
          }
        }
      })
      .catch(() => null)
      .then(async (finished) => {
        if (finished) {
          return finished
        }
        if (cancelled) {
          return cancelledMcpApp(app)
        }
        if (result) {
          const fresh = await fallback().catch(() => null)
          if (fresh && sameTarget(fresh, app)) {
            return fresh
          }
        }
        return (
          preview.terminal ?? {
            ...app,
            previewState: 'unavailable' as const,
            revision: randomUUID()
          }
        )
      })
    if (!cancelled) {
      return completion
    }
    const alias = Promise.resolve(cancelledMcpApp(app))
    for (const revision of revisions) {
      if (revision) {
        completions.set(revision, alias)
      }
    }
    return completion
  }
}
