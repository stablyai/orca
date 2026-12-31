import type { MobileSessionGroups } from './mobile-session-groups'
import { AGENT_SESSION_REVEAL_BACKGROUND_PREVIEW_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { useOptionalHostProtocolGates } from '../components/host-connection/host-protocol-gates-context'
import { hostRouteWithNotice } from '../host-route-notice'
import { useHostUpdateToast } from '../host-update-notice/HostUpdateNotice'
import { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import { botGroupRouteHref } from '../bots/bot-group-room-host'
import { useWorkspaceExecutionHost } from '../navigation/workspace-execution-host'
import { useWorkspaceRouteHandoff } from '../navigation/workspace-route-handoff'
import { useRouteRelaysCapability } from '../worktree/execution-hosts/workspace-server-context'
import {
  openMobileStructuredSession,
  mobileStructuredSessionHref
} from './native-chat/agent-session/open-mobile-structured-session'
import type { StructuredSessionOpenSource } from '#shared/agent-session/view/open-structured-agent-session'
import { mobileStructuredSessionOpenMessage } from './native-chat/agent-session/mobile-structured-session-open-message'
import { translate } from '../i18n/mobile-i18n'
import type { StructuredAgentId } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { isStructuredAgentId } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { worktreeIdsEqual } from '#shared/worktree/id'
import type { MobileSessionTab } from './tabs/mobile-session-tabs'
import {
  keepReturnedFile,
  pendingSelectionTabId,
  withoutPendingTabId
} from './tabs/pending-session-selection'
import { failToast } from '../components/feedback/fail-toast'

export type OpenMobileNativeSessionOptions = {
  /** A tab whose optimistic activation failed; skip it in local inventory and selection pinning. */
  failedTabId?: string
  /** Returns true when a newer pane navigation request supersedes this open. */
  isCancelled?: () => boolean
  /** The chat about to show here, which can differ from the one asked for. */
  onOpened?: (chat: { id: string; sessionId: string }) => void
}

/** Starts the chat to open; a tab picked before it settles wins over it. `refusal`: why the host
 *  would not, null when it failed otherwise. */
type MobileNativeSessionStart = (
  hostUpdate: string
) => Promise<StructuredSessionOpenSource | { refusal: string | null }>

function buildOpenedStructuredChatTab(
  resultTab: { id: string; agent: StructuredAgentId; title?: string; tabless?: true },
  sessionId: string,
  existing: MobileSessionTab | undefined
): MobileSessionTab {
  if (!resultTab.tabless && existing) {
    return existing
  }
  const fallbackTitle = existing?.type === 'agent-session' ? existing.title : undefined
  return {
    type: 'agent-session',
    id: resultTab.id,
    sessionId,
    agent: resultTab.agent,
    title: resultTab.title ?? fallbackTitle ?? resultTab.agent,
    isActive: false
  }
}

export function useMobileStructuredSessionOpening(
  scope: Pick<
    MobileSessionGroups,
    'route' | 'connection' | 'tabState' | 'selection' | 'feedback' | 'tabSwitching'
  > &
    Partial<Pick<MobileSessionGroups, 'tabApplication'>>
) {
  const executionHost = useWorkspaceExecutionHost()
  const router = useWorkspaceRouteHandoff()
  const gates = useOptionalHostProtocolGates()
  const relaysBackgroundPreview = useRouteRelaysCapability(
    AGENT_SESSION_REVEAL_BACKGROUND_PREVIEW_RUNTIME_CAPABILITY
  )
  const backgroundPreview: boolean | 'probe' = !relaysBackgroundPreview
    ? false
    : gates && !gates.statusPending
      ? gates.hostCapabilities.includes(AGENT_SESSION_REVEAL_BACKGROUND_PREVIEW_RUNTIME_CAPABILITY)
      : 'probe'
  // A chat only a newer Orca on this computer reopens says so as the shared update line.
  const hostUpdate = useHostUpdateToast()
  const { hostId, worktreeId } = scope.route
  const { client, connState } = scope.connection
  const { showToast } = scope.feedback
  const { switchSessionTab } = scope.tabSwitching
  const generation = client?.getGeneration?.()
  const owner = useMemo(
    () => ({ hostId, executionHost, worktreeId, client, connState, generation }),
    [hostId, executionHost, worktreeId, client, connState, generation]
  )
  const live = useRef<typeof owner | null>(owner)
  const attempt = useRef(0)
  useLayoutEffect(() => {
    live.current = owner
    return () => {
      live.current = null
      attempt.current++
    }
  }, [owner])
  return useCallback(
    async (
      opening: StructuredSessionOpenSource | MobileNativeSessionStart,
      options?: OpenMobileNativeSessionOptions
    ) => {
      if (!client || connState !== 'connected' || client.getState() !== 'connected') {
        return
      }
      const ticket = ++attempt.current
      const switchSeq = ++scope.tabState.tabSwitchSeqRef.current
      const failedTabId = options?.failedTabId
      if (
        failedTabId &&
        pendingSelectionTabId(scope.selection.pendingSelectionRef.current) === failedTabId
      ) {
        scope.selection.pendingSelectionRef.current = withoutPendingTabId(
          scope.selection.pendingSelectionRef.current
        )
      }
      if (failedTabId && scope.tabState.selectedSessionTabIdRef.current === failedTabId) {
        scope.tabState.selectedSessionTabIdRef.current = null
      }
      const sourceId = scope.tabState.activeSessionTabIdRef.current
      if (
        sourceId &&
        sourceId !== failedTabId &&
        scope.tabState.sessionTabsRef.current.some((tab) => tab.id === sourceId)
      ) {
        keepReturnedFile(scope.selection.pendingSelectionRef, sourceId)
        // A late acknowledgement of the visible tab must not cancel this newer open.
        if (pendingSelectionTabId(scope.selection.pendingSelectionRef.current) === sourceId) {
          scope.selection.pendingSelectionRef.current = null
        }
        scope.tabState.selectedSessionTabIdRef.current = sourceId
      }
      const selected = scope.tabState.selectedSessionTabIdRef.current
      const pending = scope.selection.pendingSelectionRef.current
      const current = () =>
        live.current === owner &&
        ticket === attempt.current &&
        !options?.isCancelled?.() &&
        scope.tabState.tabSwitchSeqRef.current === switchSeq &&
        scope.selection.pendingSelectionRef.current === pending &&
        (selected === null && failedTabId !== undefined
          ? true
          : scope.tabState.selectedSessionTabIdRef.current === selected)
      const source = typeof opening === 'function' ? await opening(hostUpdate.message) : opening
      if (!current()) {
        return
      }
      if ('refusal' in source) {
        failToast(
          showToast,
          source.refusal ?? translate('bots.chatStartFailed', 'Couldn’t start the chat'),
          3_000
        )
        return
      }
      const previewTabId = scope.tabApplication?.previewChatTabIdRef?.current
      const result = await openMobileStructuredSession({
        client,
        source,
        current,
        backgroundPreview,
        inventory: {
          worktreeId,
          tabs: scope.tabState.sessionTabsRef.current.flatMap((tab) =>
            tab.type === 'agent-session' && tab.id !== failedTabId && tab.id !== previewTabId
              ? [{ id: tab.id, sessionId: tab.sessionId, agent: tab.agent }]
              : []
          )
        }
      })
      if (!current()) {
        return
      }
      if (result.kind === 'opened') {
        if (!worktreeIdsEqual(result.target.worktreeId, worktreeId)) {
          router.push(mobileStructuredSessionHref(hostId, result.target))
        } else if (isStructuredAgentId(result.tab.agent)) {
          const existing = scope.tabState.sessionTabsRef.current.find(
            (tab) => tab.id === result.tab.id
          )
          const tab = buildOpenedStructuredChatTab(
            { ...result.tab, agent: result.tab.agent },
            result.target.sessionId,
            existing
          )
          const openedTab =
            result.tab.tabless && tab.type === 'agent-session'
              ? (scope.tabApplication?.openPreviewChatTab?.(tab) ?? tab)
              : tab
          if (result.tab.tabless) {
            scope.tabState.activeSessionTabIdRef.current = openedTab.id
            scope.tabState.selectedSessionTabIdRef.current = openedTab.id
          }
          if (openedTab.type === 'agent-session') {
            options?.onOpened?.(openedTab)
          }
          switchSessionTab(openedTab, { activate: false })
        }
      } else if (result.kind === 'room') {
        // The workspace router adds this route's server, so the room opens on the same computer.
        router.push(botGroupRouteHref(hostId, result.groupId, undefined, result.threadId))
      } else if (result.kind === 'failed' && result.failure.reason === 'workspace-missing') {
        router.dismissTo(hostRouteWithNotice(hostId, 'worktree-missing'))
      } else if (result.kind === 'failed') {
        showToast(
          {
            message: mobileStructuredSessionOpenMessage(
              result.failure.reason,
              source.kind === 'sender' ? (source.displayName ?? '') : (source.agent ?? ''),
              undefined,
              undefined,
              hostUpdate.message
            ),
            // Only an update reopens it: the shared notice's Update.
            action: result.failure.reason === 'unsupported' ? hostUpdate.action : null
          },
          3_000
        )
      }
    },
    [
      owner,
      backgroundPreview,
      client,
      connState,
      worktreeId,
      hostId,
      hostUpdate,
      router,
      scope,
      showToast,
      switchSessionTab
    ]
  )
}
