// A coda SessionStart clears the pane's cached status row without producing a payload; the
// server ingest path must notify removal so a failed Stop row does not linger in subscribers.
// The event name rides inside the stdin JSON (posted as the form `payload` field), and the
// shared normalizer clears the cached row during normalization, so the prior row must be
// captured before that pass.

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

/** Reads the coda event name from the envelope or the nested stdin payload (string or object). */
function readCodaEventName(body: Record<string, unknown>): string | undefined {
  const direct =
    readFirstString(body, ['hook_event_name', 'hookEventName', 'hook_type', 'hookType']) ??
    undefined
  if (direct) {
    return direct
  }
  const rawPayload = body.payload
  // Form transport wraps the stdin JSON as a string; raw-json-v1 inlines it as an object.
  if (typeof rawPayload === 'object' && rawPayload !== null) {
    return (
      readFirstString(rawPayload as Record<string, unknown>, [
        'hook_event_name',
        'hookEventName',
        'hook_type',
        'hookType'
      ]) ?? undefined
    )
  }
  if (typeof rawPayload !== 'string' || rawPayload.trim() === '') {
    return undefined
  }
  try {
    const parsed: unknown = JSON.parse(rawPayload)
    if (typeof parsed !== 'object' || parsed === null) {
      return undefined
    }
    return (
      readFirstString(parsed as Record<string, unknown>, [
        'hook_event_name',
        'hookEventName',
        'hook_type',
        'hookType'
      ]) ?? undefined
    )
  } catch {
    return undefined
  }
}

/** Captures the pane's cached row before coda normalization clears it. */
export function readPaneStatusRowForCodaClear(
  state: HookListenerState,
  resolvePaneKeyAlias: (paneKey: string) => string,
  aliasedBody: unknown
): AgentHookEventPayload | undefined {
  if (typeof aliasedBody !== 'object' || aliasedBody === null) {
    return undefined
  }
  const rawPaneKey = (aliasedBody as Record<string, unknown>).paneKey
  if (typeof rawPaneKey !== 'string' || rawPaneKey.trim() === '') {
    return undefined
  }
  return state.lastStatusByPaneKey.get(resolvePaneKeyAlias(rawPaneKey.trim()))
}

/**
 * Notifies removal for a coda SessionStart, whose normalization clears the pane's cached
 * status row without producing a payload. `priorRow` must be captured before normalization;
 * the clear is only published when normalization actually removed the cached row, so a
 * rejected event (mismatched tabId, unknown event) never fakes an idle state.
 */
export function notifyCodaSessionStartClear(
  host: CodaSessionStartClearHost,
  body: unknown,
  priorRow: AgentHookEventPayload | null | undefined
): void {
  if (typeof body !== 'object' || body === null) {
    return
  }
  const record = body as Record<string, unknown>
  if (readCodaEventName(record) !== 'SessionStart') {
    return
  }
  const rawPaneKey = typeof record.paneKey === 'string' ? record.paneKey.trim() : ''
  if (!rawPaneKey) {
    return
  }
  const paneKey = host.resolvePaneKeyAlias(rawPaneKey)
  const row = priorRow ?? host.state.lastStatusByPaneKey.get(paneKey)
  if (!row) {
    return
  }
  // Normalization rejected the event without clearing the cache: the row must stay.
  if (host.state.lastStatusByPaneKey.get(paneKey) === row) {
    return
  }
  host.commitStatusRowMutation(row, undefined)
  host.scheduleStatusPersist()
  host.notifyStatusChangeListeners()
  host.emitPaneStatusCleared({ paneKey })
}
