import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ActivateTab } from '../../../../shared/rpc-contract/session-tabs/session-tabs-schemas-params'
import {
  navigationTargetsHost,
  resolveRuntimeNavigationTarget
} from '../../../../shared/remote-runtime/session-graph/runtime-navigation'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useAppStore } from '@/store'
import {
  structuredChatTabActivationParams,
  type StructuredChatTabActivationOptions
} from './structured-agent-session-host-navigation'

const rpc = vi.hoisted(() => vi.fn<(...args: unknown[]) => Promise<unknown>>())

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => rpc(...args)
}))

import {
  activateStructuredAgentSessionTab,
  activateStructuredAgentSessionTabOnOwner
} from './structured-agent-session-tab-activation'

const LOCAL: RuntimeClientTarget = { kind: 'local' }
const SERVER: RuntimeClientTarget = { kind: 'environment', environmentId: 'paired-server' }

/** Whether the host, deciding session.tabs.activate for a desktop IPC caller (no clientKind), sends
 *  ui:focusEditorTab back to the owner's window. */
function hostRefocusesWindow(
  sessionId: string,
  owner: RuntimeClientTarget,
  options?: StructuredChatTabActivationOptions
): boolean {
  const params = ActivateTab.parse(
    structuredChatTabActivationParams('folder:bot-home', sessionId, owner, options)
  )
  return navigationTargetsHost(
    resolveRuntimeNavigationTarget({
      navigation: params.navigation,
      notifyClients: params.notifyClients
    })
  )
}

function orders<T>(items: readonly T[]): T[][] {
  return items.length <= 1
    ? [[...items]]
    : items.flatMap((item, index) =>
        orders([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [item, ...rest])
      )
}

beforeEach(() => {
  rpc.mockReset().mockResolvedValue({})
  useAppStore.setState(useAppStore.getInitialState(), true)
})

describe('a chat this window selected', () => {
  it('stays selected however the host answers earlier selections', () => {
    // An Activity open of a bot's thread chat, then the person's pick of the bot's Home on its page.
    const picks = ['thread-chat', 'home']
    for (const replies of orders(picks)) {
      let selected = picks.at(-1)
      for (const sessionId of replies) {
        if (hostRefocusesWindow(sessionId, LOCAL, { shownHere: true })) {
          selected = sessionId
        }
      }
      expect(selected).toBe('home')
    }
  })

  it('keeps every other activation as it was', () => {
    expect(hostRefocusesWindow('home', LOCAL, { callerOnly: true })).toBe(false)
    expect(hostRefocusesWindow('home', SERVER, { shownHere: true })).toBe(true)
    // A Home not in this window yet opens when the host's activation arrives.
    expect(hostRefocusesWindow('home', LOCAL)).toBe(true)
  })

  it('suppresses local host echo on local tab activation while keeping fallback host activation awaitable', async () => {
    const worktreeId = 'folder:bot-home'
    const tab = useAppStore.getState().createUnifiedTab(worktreeId, 'agent-session', {
      entityId: 'home-chat',
      label: 'Home',
      activate: false
    })

    expect(
      activateStructuredAgentSessionTab({
        worktreeId,
        tabId: tab.id,
        target: LOCAL
      })
    ).toBe(true)
    expect(rpc).toHaveBeenCalledWith(LOCAL, 'session.tabs.activate', {
      worktree: `id:${worktreeId}`,
      tabId: 'agent-session:home-chat',
      navigation: 'clients'
    })

    rpc.mockClear()
    const pending = Promise.withResolvers<unknown>()
    rpc.mockReturnValueOnce(pending.promise)
    let settled = false
    const fallback = activateStructuredAgentSessionTabOnOwner(worktreeId, 'home-chat', LOCAL).then(
      () => {
        settled = true
      }
    )

    await Promise.resolve()
    expect(settled).toBe(false)
    expect(rpc).toHaveBeenCalledWith(LOCAL, 'session.tabs.activate', {
      worktree: `id:${worktreeId}`,
      tabId: 'agent-session:home-chat'
    })

    pending.resolve({})
    await fallback
    expect(settled).toBe(true)
  })
})
