import { describe, expect, it, vi } from 'vitest'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { closeStructuredChat } from './structured-agent-session-close-method'

function rig(replaced: boolean, providers: ({ generation: string; fence: number } | null)[] = []) {
  const stopped: string[] = []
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
    close: vi.fn(async (_id: string, _cause: string, admit?: (work: unknown) => boolean) => {
      if (admit && !admit({ sessionId: 's1', state: 'idle' })) {
        throw new Error('The user kept this chat open.')
      }
      stopped.push('s1')
    }),
    closeProbe: () => ({ providerChild: providers.shift() ?? null }),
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
  return { host, ctx, setVisibility, stopped }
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

  it('a forced close stops nothing when a replacement provider started since it looked', async () => {
    const { host, ctx, stopped } = rig(false, [
      { generation: 'g1', fence: 1 },
      { generation: 'g2', fence: 2 }
    ])
    const result = await closeStructuredChat(ctx, 's1', () => host, undefined, true)
    expect(result).toEqual({ superseded: true })
    expect(stopped).toEqual([])
  })

  it('a forced close stops the provider it met', async () => {
    const { host, ctx, stopped } = rig(false, [
      { generation: 'g1', fence: 1 },
      { generation: 'g1', fence: 1 }
    ])
    const result = await closeStructuredChat(ctx, 's1', () => host, undefined, true)
    expect(result).toEqual({ superseded: false })
    expect(stopped).toEqual(['s1'])
  })
})
