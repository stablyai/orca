import { describe, expect, it, vi } from 'vitest'
import { chatTabId } from './agent-session-tab-layout'

const registry = vi.hoisted((): { host: unknown } => ({ host: null }))

vi.mock('../../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => registry.host
}))

const { admitStructuredSessionTabPublication } =
  await import('./structured-session-tab-publication')

describe('a chat tab open that lands after its opener gave up', () => {
  it('takes the row back when the visibility write commits past the opener’s budget', async () => {
    const writes: { sessionId: string; visible: boolean; tabId?: string }[] = []
    let wanted = true
    let visibleTab: string | null = null
    registry.host = {
      setSessionTabVisibility: async (
        sessionId: string,
        visible: boolean,
        tabId?: string,
        options?: { capture?: (winner: string | null) => void }
      ) => {
        writes.push({ sessionId, visible, ...(tabId !== undefined ? { tabId } : {}) })
        if (visible) {
          // The write reaches the journal worker, then the opener's budget runs out.
          visibleTab = tabId ?? chatTabId(sessionId)
          options?.capture?.(visibleTab)
          wanted = false
        } else {
          visibleTab = null
        }
      },
      getSessionTabId: () => visibleTab
    }
    const opened = await admitStructuredSessionTabPublication(
      { sessionId: 'chat-late', wanted: () => wanted },
      () => Promise.resolve()
    )
    expect(writes.map((write) => write.visible)).toEqual([true, false])
    expect(opened.tabId).toBe(chatTabId('chat-late'))
    expect(opened.eligible()).toBe(false)
  })
})
