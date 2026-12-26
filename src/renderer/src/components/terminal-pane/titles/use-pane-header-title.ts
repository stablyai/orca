import { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import { useShallow } from '@/store/shallow'
import { useAppStoreEntry, useAppStoreKey } from '@/store/use-app-store-keys'
import { useAppStateView, useAppViewExternalStore } from '@/store/retained-views/app-state-view'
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
import { terminalTabActivityToAgentDotState } from '@/components/tab-bar/terminal-tabs/terminal-tab-activity-status'
import { agentRowDisplayDotState } from '../../../../../shared/agent-row-dot-state'
import { resolveRowProgramStatus } from '@/lib/program-status/agent-row-presentation'
import { isProgramStatusRow } from '../../../../../shared/program-status/program-status-row'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import {
  resolvePaneHeaderTitle,
  type PaneHeaderTitleResult
} from '../../../../../shared/agent-status/presentation/pane-header-title'
import { generatedTitleReplacesExisting } from '../../../../../shared/agent-status/presentation/agent-generated-tab-title-rules'
import type { AgentType } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { AiVaultSessionTitle } from '../../../../../shared/ai-vault/contracts/ai-vault-session-title'
import { isPaneNamedByTab } from './split-pane-header-mode'

/** Title inputs every pane of one tab shares; read once per tab, not once per pane. */
export type PaneHeaderTabSources = {
  isNamedByTab: boolean
  autoGenerateTitle: boolean
  sessionTitle: AiVaultSessionTitle | null
  shell: string | undefined
  defaultTitle: string | undefined
  leafAgentTypes: Readonly<Record<string, AgentType | undefined>>
}

export type PaneHeaderTitleView = PaneHeaderTitleResult & {
  agentType: AgentType | null
  isProgramStatus: boolean
  /** Null while idle: the header shows a glyph only for live or settled agent states. */
  dotState: AgentDotState | null
  progress: number | undefined
  unread: boolean
}

type StickyConversation = { identity: string | null; name: string | null }

const subscribeNothing = (): (() => void) => () => {}

function samePaneHeaderTitle(a: PaneHeaderTitleResult, b: PaneHeaderTitleResult): boolean {
  return a.title === b.title && a.subLabel === b.subLabel && a.source === b.source
}

export function usePaneHeaderTabSources({
  tabId,
  worktreeId,
  paneCount
}: {
  tabId: string
  worktreeId: string
  paneCount: number
}): PaneHeaderTabSources {
  const isNamedByTab = isPaneNamedByTab(paneCount)
  const leafAgentTypes = useAgentPresentation(
    `terminal-types\0${tabId}`,
    useCallback((projection) => projection.terminalLeafAgentTypes(tabId), [tabId])
  )
  const autoGenerateTitle = useAppStoreKey(
    'settings',
    (settings) => settings?.tabAutoGenerateTitle === true
  )
  const { sessionTitle, shell, defaultTitle } = useAppStoreEntry(
    'tabsByWorktree',
    worktreeId,
    useShallow((tabs) => {
      const tab = tabs?.find((candidate) => candidate.id === tabId)
      return {
        sessionTitle: tab?.aiVaultTitle ?? null,
        shell: tab?.shellOverride,
        defaultTitle: tab?.defaultTitle
      }
    })
  )
  return useMemo(
    () => ({
      isNamedByTab,
      autoGenerateTitle,
      sessionTitle,
      shell,
      defaultTitle,
      leafAgentTypes
    }),
    [isNamedByTab, autoGenerateTitle, sessionTitle, shell, defaultTitle, leafAgentTypes]
  )
}

/** One split pane's header, selected as primitives so OSC spinner frames that only change decoration don't re-render it. */
export function usePaneHeaderTitle({
  tabId,
  leafId,
  paneId,
  userTitle,
  folderPath,
  tabSources
}: {
  tabId: string
  leafId: string
  paneId: number
  userTitle: string | undefined
  folderPath: string
  tabSources: PaneHeaderTabSources
}): PaneHeaderTitleView {
  const paneKey = makePaneKey(tabId, leafId)
  // Title-detected agents without hooks publish rows under the legacy numeric-slot key.
  const stableRow = useWorktreeAgentRow(paneKey)
  const legacyRow = useWorktreeAgentRow(`${tabId}:${paneId}`)
  const row = stableRow ?? legacyRow
  const unread = useAppStoreEntry(
    'unreadAgentCompletionPanes',
    paneKey,
    (marker) => readAgentAttentionUnreadReason(marker) !== null
  )

  const agentType = row?.agentType ?? tabSources.leafAgentTypes[leafId] ?? null
  const status = row?.entry ?? null
  // A conversation name belongs to one agent session; a new agent or session must not inherit it.
  const conversationIdentity = agentType
    ? `${agentType}\0${status?.providerSession?.id ?? ''}`
    : null
  const stickyRef = useRef<StickyConversation>({ identity: null, name: null })
  const cachedRef = useRef<PaneHeaderTitleResult | null>(null)
  const view = useAppStateView()
  const liveTitles = getAppLiveTabTitleStore()
  const subscribe = useCallback(
    (listener: () => void) =>
      liveTitles ? liveTitles.paneTitles.subscribeKey(tabId, listener) : subscribeNothing(),
    [liveTitles, tabId]
  )
  // The live pane-title key also fires when the baseline record changes, so one subscription covers both.
  const getSnapshot = (): PaneHeaderTitleResult => {
    const sticky = stickyRef.current
    const next = resolvePaneHeaderTitle({
      userTitle,
      agentStatus: status,
      agentType,
      sessionTitle: tabSources.sessionTitle,
      autoGenerateTitle: tabSources.autoGenerateTitle,
      folderPath,
      shellName: tabSources.shell,
      defaultTitle: tabSources.defaultTitle,
      oscTitle: readLiveRuntimePaneTitle(view.getState().runtimePaneTitlesByTabId, tabId, paneId),
      previousConversationName: sticky.identity === conversationIdentity ? sticky.name : null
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
    const sticky = stickyRef.current
    if (sticky.identity !== conversationIdentity) {
      stickyRef.current = { identity: conversationIdentity, name: null }
    }
    if (resolved.source === 'conversation') {
      stickyRef.current.name = resolved.title
    } else if (status && generatedTitleReplacesExisting(status)) {
      stickyRef.current.name = null
    }
  }, [resolved, conversationIdentity, status])

  const programStatus = row ? resolveRowProgramStatus(row) : null
  const displayDotState = row
    ? (programStatus?.dotStateOverride ?? agentRowDisplayDotState(row))
    : null

  return {
    ...resolved,
    agentType,
    isProgramStatus: Boolean(row && isProgramStatusRow(row.entry)),
    dotState: displayDotState ? terminalTabActivityToAgentDotState(displayDotState) : null,
    progress: programStatus?.presentation.progress,
    unread
  }
}
