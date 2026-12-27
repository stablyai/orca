import type { MobileSessionGroups } from './mobile-session-groups'
import type { ToastContent } from '../components/feedback/toast-content'
import { hostRouteWithNotice } from '../host-route-notice'
import { useHostUpdateToast } from '../host-update-notice/HostUpdateNotice'
import { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import { botGroupRouteHref } from '../bots/bot-group-room-host'
import { useWorkspaceExecutionHost } from '../navigation/workspace-execution-host'
import { useWorkspaceRouteHandoff } from '../navigation/workspace-route-handoff'
import {
  openMobileStructuredSession,
  mobileStructuredSessionHref
} from './native-chat/agent-session/open-mobile-structured-session'
import type { StructuredSessionOpenSource } from '../../../src/shared/agent-session/view/open-structured-agent-session'
import { mobileStructuredSessionOpenMessage } from './native-chat/agent-session/mobile-structured-session-open-message'
import { translate } from '../i18n/mobile-i18n'
import { isStructuredAgentId } from '../../../src/shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { worktreeIdsEqual } from '../../../src/shared/worktree/id'
import type { MobileSessionTab } from './tabs/mobile-session-tabs'
import {
  keepReturnedFile,
  pendingSelectionTabId,
  withoutPendingTabId
} from './tabs/pending-session-selection'

export type OpenMobileNativeSessionOptions = {
  /** A tab whose optimistic activation failed; skip it in local inventory and selection pinning. */
  failedTabId?: string
  /** Returns true when a newer pane navigation request supersedes this open. */
  isCancelled?: () => boolean
  /** Opens the chat over the page in front, so Back returns there; that page says why it couldn't. */
  page?: { showToast: (toast: string | ToastContent, duration?: number) => void }
}

/** Starts the chat to open; a tab picked before it settles wins over it. `refusal`: why the host
 *  would not, null when it failed otherwise. */
export type MobileNativeSessionStart = (
  hostUpdate: string
) => Promise<StructuredSessionOpenSource | { refusal: string | null }>

export function useMobileStructuredSessionOpening(
  scope: Pick<
    MobileSessionGroups,
    'route' | 'connection' | 'tabState' | 'selection' | 'feedback' | 'tabSwitching'
  >
) {
  const executionHost = useWorkspaceExecutionHost()
  const router = useWorkspaceRouteHandoff()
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
      const page = options?.page
      const say = page?.showToast ?? showToast
      const sayUnreachable = () =>
        !options?.isCancelled?.() &&
        page?.showToast(mobileStructuredSessionOpenMessage('unreachable'), 3_000)
      // A newer open drops this one quietly; a lost connection says so.
      const sayIfLost = () => live.current !== owner && sayUnreachable()
      if (!client || connState !== 'connected' || client.getState() !== 'connected') {
        sayUnreachable()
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
        sayIfLost()
        return
      }
      if ('refusal' in source) {
        say(source.refusal ?? translate('bots.chatStartFailed', 'Couldn’t start the chat'), 3_000)
        return
      }
      const result = await openMobileStructuredSession({
        client,
        source,
        current,
        inventory: {
          worktreeId,
          tabs: scope.tabState.sessionTabsRef.current.flatMap((tab) =>
            tab.type === 'agent-session' && tab.id !== failedTabId
              ? [{ id: tab.id, sessionId: tab.sessionId, agent: tab.agent }]
              : []
          )
        }
      })
      if (!current()) {
        sayIfLost()
        return
      }
      if (result.kind === 'opened') {
        if (page || !worktreeIdsEqual(result.target.worktreeId, worktreeId)) {
          router.push(mobileStructuredSessionHref(hostId, result.target))
        } else if (isStructuredAgentId(result.tab.agent)) {
          const existing = scope.tabState.sessionTabsRef.current.find(
            (tab) => tab.id === result.tab.id
          )
          const tab: MobileSessionTab = existing ?? {
            type: 'agent-session',
            id: result.tab.id,
            sessionId: result.target.sessionId,
            agent: result.tab.agent,
            title: result.tab.agent,
            isActive: false
          }
          switchSessionTab(tab, { activate: false })
        }
      } else if (result.kind === 'room') {
        // The workspace router adds this route's server, so the room opens on the same computer.
        router.push(botGroupRouteHref(hostId, result.groupId, undefined, result.threadId))
      } else if (
        !page &&
        result.kind === 'failed' &&
        result.failure.reason === 'workspace-missing'
      ) {
        router.replace(hostRouteWithNotice(hostId, 'worktree-missing'))
      } else if (result.kind === 'failed') {
        say(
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
      } else if (result.kind === 'superseded') {
        sayUnreachable()
      }
    },
    [
      owner,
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
