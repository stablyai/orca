import { useCallback, useLayoutEffect, useRef } from 'react'
import {
  useAppStateValue,
  useAppStateView,
  useAppViewExternalStore
} from '@/store/retained-views/app-state-view'
import {
  getAppLiveTabTitleStore,
  readLiveRuntimePaneTitle
} from '@/store/keyed-subscriptions/live-tab-title-store'
import {
  useAgentPresentation,
  useWorktreeAgentRow
} from '../../sidebar/workspace-card/activity/useWorktreeAgentRows'
import { readAgentAttentionUnreadReason } from '@/attention/agent-attention-contract'
import type { AgentDotState } from '@/components/agent/status/AgentStateDot'
import { agentRowDisplayDotState } from '../../../../../shared/agent-row-dot-state'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import {
  resolvePaneHeaderTitle,
  type PaneHeaderTitleResult,
  type PaneHeaderTitleSources
} from '../../../../../shared/agent-status/presentation/pane-header-title'
import type { AgentType } from '../../../../../shared/agent-status/contracts/agent-status-types'

export type PaneHeaderTitleView = PaneHeaderTitleResult & {
  agentType: AgentType | null
  shell: string | undefined
  /** Null while idle: the header shows a glyph only for live or settled agent states. */
  dotState: AgentDotState | null
  unread: boolean
}

const subscribeNothing = (): (() => void) => () => {}

function samePaneHeaderTitle(a: PaneHeaderTitleResult, b: PaneHeaderTitleResult): boolean {
  return a.title === b.title && a.subLabel === b.subLabel && a.source === b.source
}

function headerDotState(state: AgentDotState): AgentDotState | null {
  return state === 'idle' || state === 'unverifiable' ? null : state
}

/** One split pane's header inputs, selected as primitives so OSC spinner frames that only change decoration don't re-render it. */
export function usePaneHeaderTitle({
  tabId,
  worktreeId,
  leafId,
  paneId,
  userTitle,
  folderPath
}: {
  tabId: string
  worktreeId: string
  leafId: string
  paneId: number
  userTitle: string | undefined
  folderPath: string
}): PaneHeaderTitleView {
  const paneKey = makePaneKey(tabId, leafId)
  // Title-detected agents without hooks publish rows under the legacy numeric-slot key.
  const stableRow = useWorktreeAgentRow(paneKey)
  const legacyRow = useWorktreeAgentRow(`${tabId}:${paneId}`)
  const row = stableRow ?? legacyRow
  const leafAgentType = useAgentPresentation(
    `terminal-types\0${tabId}`,
    useCallback(
      (projection) => projection.terminalLeafAgentTypes(tabId)[leafId] ?? null,
      [tabId, leafId]
    )
  )
  const autoGenerateTitle = useAppStateValue((s) => s.settings?.tabAutoGenerateTitle === true)
  const sessionTitle = useAppStateValue(
    (s) => s.tabsByWorktree[worktreeId]?.find((tab) => tab.id === tabId)?.aiVaultTitle ?? null
  )
  const shell = useAppStateValue(
    (s) => s.tabsByWorktree[worktreeId]?.find((tab) => tab.id === tabId)?.shellOverride
  )
  const defaultTitle = useAppStateValue(
    (s) => s.tabsByWorktree[worktreeId]?.find((tab) => tab.id === tabId)?.defaultTitle
  )
  const unread = useAppStateValue(
    (s) =>
      readAgentAttentionUnreadReason(s.unreadAgentCompletionPanes[paneKey]) !== null ||
      readAgentAttentionUnreadReason(s.unreadTerminalPanes[paneKey]) !== null
  )

  const agentType = row?.agentType ?? leafAgentType
  const stickyConversationRef = useRef<string | null>(null)
  const cachedRef = useRef<PaneHeaderTitleResult | null>(null)
  const view = useAppStateView()
  const liveTitles = getAppLiveTabTitleStore()
  const subscribe = useCallback(
    (listener: () => void) =>
      liveTitles ? liveTitles.paneTitles.subscribeKey(tabId, listener) : subscribeNothing(),
    [liveTitles, tabId]
  )
  const sources: PaneHeaderTitleSources = {
    userTitle,
    agentStatus: row?.entry ?? null,
    agentType,
    sessionTitle,
    autoGenerateTitle,
    folderPath,
    shellName: shell,
    defaultTitle
  }
  // The live pane-title key also fires when the baseline record changes, so one subscription covers both.
  const getSnapshot = (): PaneHeaderTitleResult => {
    const oscTitle = readLiveRuntimePaneTitle(
      view.getState().runtimePaneTitlesByTabId,
      tabId,
      paneId
    )
    const next = resolvePaneHeaderTitle({
      ...sources,
      oscTitle,
      previousConversationName: stickyConversationRef.current
    })
    const cached = cachedRef.current
    if (cached && samePaneHeaderTitle(cached, next)) {
      return cached
    }
    cachedRef.current = next
    return next
  }
  const resolved = useAppViewExternalStore(subscribe, getSnapshot)
  useLayoutEffect(() => {
    if (resolved.source === 'conversation') {
      stickyConversationRef.current = resolved.title
    }
  }, [resolved])

  return {
    ...resolved,
    agentType,
    shell,
    dotState: row ? headerDotState(agentRowDisplayDotState(row)) : null,
    unread
  }
}
