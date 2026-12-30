import { useEffect } from 'react'
import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { CODEX_THREAD_NAMES_RUNTIME_CAPABILITY } from '../../../../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { structuredAgentSessionHostKey } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { structuredAgentSessionHostSupports } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-support'
import { structuredAgentSessionTargetForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { getStructuredAgentSessionTabs } from '@/runtime/native-chat/tab-inventory/structured-agent-session-tabs'

async function adoptThreadNames(target: RuntimeClientTarget, sessionIds: string[]): Promise<void> {
  try {
    if (await structuredAgentSessionHostSupports(target, CODEX_THREAD_NAMES_RUNTIME_CAPABILITY)) {
      await callRuntimeRpc(
        target,
        'agentSession.adoptCodexThreadNames',
        { sessionIds },
        { background: true }
      )
    }
  } catch (error) {
    console.warn('[structured-session-naming] reading Codex thread names failed', error)
  }
}

/** Codex can rename a thread while Orca is away: one read per host when chats open and on return. */
export function installCodexThreadNamesRefresh(): () => void {
  let tabs: ReturnType<typeof getStructuredAgentSessionTabs> | null = null
  let open: ReadonlySet<string> = new Set()
  const refresh = (reread: boolean): void => {
    const state = useAppStore.getState()
    if (!state.workspaceSessionReady) {
      return
    }
    const listed = getStructuredAgentSessionTabs(state.unifiedTabsByWorktree)
    if (listed === tabs && !reread) {
      return
    }
    tabs = listed
    const nextOpen = new Set<string>()
    const hosts = new Map<string, { target: RuntimeClientTarget; sessionIds: Set<string> }>()
    for (const tab of listed) {
      // A label kept on the tab outranks the chat's own name.
      if (tab.agentSessionAgent !== 'codex' || tab.customLabel) {
        continue
      }
      if (!reread && open.has(tab.entityId)) {
        nextOpen.add(tab.entityId)
        continue
      }
      const target = structuredAgentSessionTargetForTab(state, tab)
      if (!target) {
        continue
      }
      nextOpen.add(tab.entityId)
      const key = structuredAgentSessionHostKey(target)
      const host = hosts.get(key) ?? { target, sessionIds: new Set() }
      hosts.set(key, host)
      host.sessionIds.add(tab.entityId)
    }
    open = nextOpen
    for (const { target, sessionIds } of hosts.values()) {
      void adoptThreadNames(target, [...sessionIds])
    }
  }
  const onFocus = (): void => refresh(true)
  const stop = subscribeAppStoreKeys(['workspaceSessionReady', 'unifiedTabsByWorktree'], () =>
    refresh(false)
  )
  window.addEventListener('focus', onFocus)
  refresh(false)
  return () => {
    stop()
    window.removeEventListener('focus', onFocus)
  }
}

export function useCodexThreadNamesRefresh(): void {
  useEffect(() => installCodexThreadNamesRefresh(), [])
}
