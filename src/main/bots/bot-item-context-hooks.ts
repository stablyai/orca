import type { BotItemContextBindingFilter } from '../../shared/bots/bot-item-context-bindings'

export type BotItemsContextBindingHost = {
  store: (startUsageLimitWaits?: boolean) => {
    detachContextBindings?: (
      filter: Pick<BotItemContextBindingFilter, 'tabId' | 'sessionId' | 'groupId'>
    ) => Promise<number>
    rebindContextBindings?: (
      filter: Pick<BotItemContextBindingFilter, 'tabId' | 'sessionId'>
    ) => Promise<number>
  }
}

export function detachContextBindingsBestEffort(
  botItems: BotItemsContextBindingHost | undefined,
  filter: Pick<BotItemContextBindingFilter, 'tabId' | 'sessionId' | 'groupId'>
): void {
  try {
    void botItems
      ?.store(false)
      .detachContextBindings?.(filter)
      ?.catch(() => {})
  } catch {
    // Lifecycle hooks never fail caller operations if items DB is closed or unavailable.
  }
}

export function detachSessionsContextBindings(
  botItems: BotItemsContextBindingHost | undefined,
  sessions: readonly { sessionId: string }[]
): void {
  for (const { sessionId } of sessions) {
    detachContextBindingsBestEffort(botItems, { sessionId })
  }
}

export function detachSessionTabContextBindings(
  runtime: { botItems?: BotItemsContextBindingHost } | undefined,
  sessionId: string,
  tabIds: readonly string[] = []
): void {
  for (const tabId of tabIds) {
    detachContextBindingsBestEffort(runtime?.botItems, { tabId })
  }
  detachContextBindingsBestEffort(runtime?.botItems, { sessionId })
}

export function detachSessionTabTargets(
  runtime: { botItems?: BotItemsContextBindingHost } | undefined,
  sessionId: string,
  targets: readonly { tabId: string }[]
): void {
  detachSessionTabContextBindings(
    runtime,
    sessionId,
    targets.map((t) => t.tabId)
  )
}

export async function withClosedTabContextDetach(
  runtime: { botItems?: BotItemsContextBindingHost } | undefined,
  sessionId: string,
  tabId: string,
  close: Promise<boolean>
): Promise<boolean> {
  const closed = await close
  if (closed) {
    detachSessionTabContextBindings(runtime, sessionId, [tabId])
  }
  return closed
}

export function rebindSessionTabContextBindings(
  runtime: { botItems?: BotItemsContextBindingHost } | undefined,
  sessionId: string,
  tabId: string,
  attempted = true
): boolean {
  if (!attempted) {
    return false
  }
  try {
    const store = runtime?.botItems?.store(false)
    void store?.rebindContextBindings?.({ tabId })?.catch(() => {})
    void store?.rebindContextBindings?.({ sessionId })?.catch(() => {})
  } catch {
    // Lifecycle hooks never fail caller operations if items DB is closed or unavailable.
  }
  return true
}
