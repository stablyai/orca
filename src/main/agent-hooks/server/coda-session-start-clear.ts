// A coda SessionStart clears the pane's cached status row without producing a payload; the
// server ingest path must notify removal so a failed Stop row does not linger in subscribers.

import { readFirstString } from '../../../shared/agent-hook-listener/interactive-tool'
import type { AgentHookEventPayload } from '../../../shared/agent-hook-listener/listener-event'
import type { HookListenerState } from '../../../shared/agent-hook-listener/listener-state'

/** Server-side callbacks the extracted notifier needs; the ingest class binds them to `this`. */
export type CodaSessionStartClearHost = {
  state: HookListenerState
  resolvePaneKeyAlias(paneKey: string): string
  commitStatusRowMutation(
    before: AgentHookEventPayload | null | undefined,
    after: AgentHookEventPayload | null | undefined
  ): boolean
  scheduleStatusPersist(): void
  notifyStatusChangeListeners(): void
  emitPaneStatusCleared(clear: { paneKey: string }): void
}

export function notifyCodaSessionStartClear(host: CodaSessionStartClearHost, body: unknown): void {
  if (typeof body !== 'object' || body === null) {
    return
  }
  const record = body as Record<string, unknown>
  const rawEventName =
    readFirstString(record, ['hook_event_name', 'hookEventName', 'hook_type', 'hookType']) ??
    undefined
  if (rawEventName !== 'SessionStart') {
    return
  }
  const rawPaneKey = typeof record.paneKey === 'string' ? record.paneKey.trim() : ''
  if (!rawPaneKey) {
    return
  }
  const paneKey = host.resolvePaneKeyAlias(rawPaneKey)
  const row = host.state.lastStatusByPaneKey.get(paneKey)
  if (!row) {
    return
  }
  host.commitStatusRowMutation(row, undefined)
  host.scheduleStatusPersist()
  host.notifyStatusChangeListeners()
  host.emitPaneStatusCleared({ paneKey })
}
