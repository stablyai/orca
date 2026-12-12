import { useCallback } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { KeyedEntityStore } from '@/store/keyed-subscriptions/keyed-entity-store'
import { getAppLiveTabTitleStore } from '@/store/keyed-subscriptions/live-tab-title-store'
import {
  useAppStateViewActive,
  useAppViewExternalStore
} from '@/store/retained-views/app-state-view'
import { resolveExplicitTerminalTitleAgentType as titleAgent } from '../../../../../shared/agent-status/title/terminal-title-agent-type'
import type { TerminalAgent } from '../../../../../shared/agent-status/identity/terminal-agent'

function useTitleProjection<T, S>(
  store: KeyedEntityStore<T> | undefined,
  key: string | undefined,
  baseline: T,
  select: (value: T) => S
): S {
  const subscribe = useCallback(
    (listener: () => void) => (store && key ? store.subscribeKey(key, listener) : () => {}),
    [key, store]
  )
  return useAppViewExternalStore(
    subscribe,
    () => select((key && store ? store.get(key) : undefined) ?? baseline),
    () => select(baseline)
  )
}

function paneTitleAgents(titles: Record<number, string>): Record<number, TerminalAgent | null> {
  const agents: Record<number, TerminalAgent | null> = {}
  for (const [id, title] of Object.entries(titles)) {
    agents[Number(id)] = titleAgent(title)
  }
  return agents
}

export function useTerminalPaneTitleAgents({
  tabId,
  unifiedTabId,
  label,
  terminalTitle,
  runtimeTitles,
  hasPaneTitles
}: {
  tabId: string
  unifiedTabId?: string
  label?: string
  terminalTitle?: string
  runtimeTitles?: Record<number, string>
  hasPaneTitles: boolean
}) {
  const live = getAppLiveTabTitleStore()
  const paneAgents = useTitleProjection(
    live?.paneTitles,
    tabId,
    runtimeTitles ?? {},
    useShallow(paneTitleAgents)
  )
  const labelAgent = useTitleProjection(live?.tabLabels, unifiedTabId, label ?? '', titleAgent)
  // Pruning compares literal titles. Freeze the exact value too when the app view is retained.
  const needsTitle = !useAppStateViewActive() || hasPaneTitles
  const terminal = useTitleProjection(
    live?.terminalTitles,
    terminalTitle === undefined ? undefined : tabId,
    terminalTitle ?? '',
    useShallow((title: string) => ({
      agent: titleAgent(title),
      pruningTitle: needsTitle ? title : undefined
    }))
  )
  return { paneAgents, tabAgent: labelAgent ?? terminal.agent, pruningTitle: terminal.pruningTitle }
}
