type TabAddressedDetail = { tabId?: string }

/** Routes a tab-addressed window CustomEvent through one listener per event type instead of one per mounted terminal tab. */
export function createTabWindowEventRouter<TDetail extends TabAddressedDetail>(
  eventName: string
): (tabId: string, handler: (detail: TDetail) => void) => () => void {
  const handlersByTabId = new Map<string, Set<(detail: TDetail) => void>>()
  let installed = false

  const onEvent = (event: Event): void => {
    const rawDetail: unknown = 'detail' in event ? Reflect.get(event, 'detail') : undefined
    if (typeof rawDetail !== 'object' || rawDetail === null) {
      return
    }
    const tabId = Reflect.get(rawDetail, 'tabId')
    if (typeof tabId !== 'string' || !tabId) {
      return
    }
    const tabHandlers = handlersByTabId.get(tabId)
    if (!tabHandlers) {
      return
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: CustomEvent.detail for eventName is typed as TDetail and verified as a non-null object with string tabId.
    const detail = rawDetail as TDetail
    for (const handler of Array.from(tabHandlers)) {
      handler(detail)
    }
  }

  return (tabId, handler) => {
    let tabHandlers = handlersByTabId.get(tabId)
    if (!tabHandlers) {
      tabHandlers = new Set()
      handlersByTabId.set(tabId, tabHandlers)
    }
    tabHandlers.add(handler)
    if (!installed && typeof window !== 'undefined') {
      window.addEventListener(eventName, onEvent)
      installed = true
    }
    return () => {
      tabHandlers.delete(handler)
      if (tabHandlers.size === 0) {
        handlersByTabId.delete(tabId)
      }
      if (handlersByTabId.size === 0 && installed && typeof window !== 'undefined') {
        window.removeEventListener(eventName, onEvent)
        installed = false
      }
    }
  }
}
