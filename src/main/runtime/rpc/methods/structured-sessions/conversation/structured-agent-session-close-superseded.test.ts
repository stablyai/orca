import { describe, expect, it, vi } from 'vitest'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { closeStructuredChat } from './structured-agent-session-close-method'

function rig(replaced: boolean) {
  let tab: string | null = 'tab-1'
  const setVisibility = vi.fn(
    async (_id: string, _visible: boolean, _tab: undefined, options?: { check?: () => void }) => {
      options?.check?.()
      tab = null
    }
  )
  const host = {
    deps: {
      store: { getConversation: () => ({}) },
      logger: { warn: vi.fn() }
    },
    close: vi.fn(async () => {}),
    getSessionTabId: () => {
      const seen = tab
      // The first read is the capture; a later one sees the replacement.
      if (replaced && seen === 'tab-1') {
        tab = 'tab-2'
      }
      return seen
    },
    setSessionTabVisibility: setVisibility
  } as unknown as StructuredAgentSessionHost
  const ctx = {
    runtime: {
      bots: { list: () => [] },
      closeChatTabs: async () => ({ hostList: true }),
      captureStructuredAgentSessionPresentation: () => ({ raw: null, saved: [] }),
      currentLocalStructuredSessionPresentation: () => null,
      retireStructuredAgentSessionTabFromSnapshot: () => {},
      removeCapturedStructuredSessionSavedTabs: () => {}
    },
    callerScope: undefined
  } as unknown as Parameters<typeof closeStructuredChat>[0]
  return { host, ctx, setVisibility }
}

describe('closeStructuredChat retirement', () => {
  it('reports superseded when another operation replaced the captured tab', async () => {
    const { host, ctx, setVisibility } = rig(true)
    const result = await closeStructuredChat(
      ctx,
      's1',
      () => host,
      () => true
    )
    expect(result).toEqual({ superseded: true })
    expect(setVisibility).not.toHaveBeenCalled()
  })

  it('reports not superseded when the captured tab is hidden', async () => {
    const { host, ctx, setVisibility } = rig(false)
    const result = await closeStructuredChat(
      ctx,
      's1',
      () => host,
      () => true
    )
    expect(result).toEqual({ superseded: false })
    expect(setVisibility).toHaveBeenCalledOnce()
  })
})
