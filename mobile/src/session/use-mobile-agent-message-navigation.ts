import { useCallback, useMemo, useRef } from 'react'
import type { ToastContent } from '../components/feedback/toast-content'
import { useHostUpdateToast } from '../host-update-notice/HostUpdateNotice'
import { botGroupRouteHref } from '../bots/bot-group-room-host'
import { useRouteHandoff } from '../navigation/route-handoff'
import { useWorkspaceRouteHandoff } from '../navigation/workspace-route-handoff'
import { recomputeOn } from '../hooks/recompute-on'
import { useFocusEffect } from 'expo-router'
import type { AgentMessageSource } from '../../../src/shared/agent-session/journal/agent-session-message-source'
import {
  structuredSessionOpenFailure,
  type StructuredSessionOpenFailure
} from '../../../src/shared/agent-session/view/open-structured-agent-session'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { useRpcClientContext } from '../transport/connection/client-context'
import type { ExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import { mobileStructuredSessionOpenMessage } from './native-chat/agent-session/mobile-structured-session-open-message'
import {
  openMobileStructuredSessionWithRedirect,
  type MobileResolvedSessionHost
} from './native-chat/agent-session/mobile-paired-server-redirect'
import type { MobileSessionKeyboardStateModel } from '../terminal/session/input-controls/use-mobile-session-keyboard-state'

export type MobileAgentMessageNavigationScope = Pick<
  MobileSessionKeyboardStateModel,
  | 'hostId'
  | 'worktreeId'
  | 'activeSessionTabIdRef'
  | 'selectedSessionTabIdRef'
  | 'sessionTabsRef'
  | 'pendingSelectionRef'
>

export function useMobileAgentMessageNavigation(
  client: RpcClient | null,
  navigate: (worktreeId: string, paneKey: string, resolvedHost?: MobileResolvedSessionHost) => void,
  sourceKey: string,
  showToast: (toast: string | ToastContent, duration?: number) => void,
  {
    hostId,
    worktreeId,
    activeSessionTabIdRef,
    selectedSessionTabIdRef,
    sessionTabsRef,
    pendingSelectionRef
  }: MobileAgentMessageNavigationScope,
  hostRoute?: { hostId: string; executionHost?: ExecutionHostId }
) {
  const rpcClients = useRpcClientContext()
  const hostContext = useMemo(
    () =>
      hostRoute
        ? {
            hostId: hostRoute.hostId,
            executionHost: hostRoute.executionHost,
            getAllClients: rpcClients.getAllClients
          }
        : undefined,
    [hostRoute?.hostId, hostRoute?.executionHost, rpcClients.getAllClients]
  )
  // A chat only a newer Orca on this computer reopens says so as the shared update line.
  const hostUpdate = useHostUpdateToast()
  const router = useWorkspaceRouteHandoff()
  const hostRouter = useRouteHandoff()
  const scope = useRef<{ active: boolean; attempt?: { key: string } }>({ active: false })
  useFocusEffect(
    useMemo(
      () =>
        recomputeOn([client, navigate, sourceKey], () => () => {
          const visit = { active: true }
          scope.current = visit
          return () => {
            visit.active = false
          }
        }),
      [client, navigate, sourceKey]
    )
  )
  return useCallback(
    (from: AgentMessageSource, sender: AgentMessageSource['senders'][number]) => {
      const visit = scope.current
      if (!visit.active) {
        return
      }
      const generation = client?.getGeneration?.()
      const messageIds =
        from.orchestration?.message === 'mail-notice'
          ? from.orchestration.messages
              .filter((message) => message.from === sender.party.address)
              .map((message) => message.messageId)
          : []
      const key = JSON.stringify([generation, sender.party, messageIds])
      if (visit.attempt?.key === key) {
        return
      }
      const sourceId = activeSessionTabIdRef.current
      if (
        !pendingSelectionRef.current &&
        sourceId &&
        sessionTabsRef.current.some((tab) => tab.id === sourceId)
      ) {
        selectedSessionTabIdRef.current = sourceId
      }
      const selected = selectedSessionTabIdRef.current
      const pending = pendingSelectionRef.current
      const attempt = { key }
      visit.attempt = attempt
      const current = () =>
        visit.active &&
        scope.current === visit &&
        visit.attempt === attempt &&
        client?.getGeneration?.() === generation &&
        selectedSessionTabIdRef.current === selected &&
        pendingSelectionRef.current === pending
      const failure = (
        outcome: StructuredSessionOpenFailure,
        resolvedHost?: MobileResolvedSessionHost
      ) => {
        if (current()) {
          const redirected = Boolean(resolvedHost)
          showToast(
            {
              message: mobileStructuredSessionOpenMessage(
                outcome.reason,
                sender.name ?? '',
                outcome.surface,
                outcome.workspaceKind,
                redirected ? undefined : hostUpdate.message
              ),
              // Only offer the origin host's Update action when the failure came from the origin host.
              action: !redirected && outcome.reason === 'unsupported' ? hostUpdate.action : null
            },
            3000
          )
        }
      }
      const deadline = Date.now() + 15_000
      void (async () => {
        if (!client || client.getState() !== 'connected') {
          failure({ reason: 'unreachable', beforeEffects: false })
          return
        }
        const known = sessionTabsRef.current.find(
          (tab) => tab.type === 'agent-session' && tab.sessionId === sender.party.orcaSessionId
        )
        const destination = await openMobileStructuredSessionWithRedirect({
          client,
          current: () => current() && Date.now() < deadline,
          deadline,
          hostContext,
          source: {
            kind: 'sender',
            party: sender.party,
            displayName: sender.name ?? undefined,
            messageIds,
            ...(known?.type === 'agent-session'
              ? {
                  fallback: { sessionId: known.sessionId, worktreeId, agent: known.agent }
                }
              : {})
          }
        })
        if (!current() || 'superseded' in destination) {
          return
        }
        if (Date.now() >= deadline) {
          failure({ reason: 'unreachable', beforeEffects: false })
          return
        }
        if ('room' in destination) {
          const { groupId, threadId } = destination.room
          const host = destination.resolvedHost
          if (host) {
            hostRouter.push(botGroupRouteHref(host.hostId, groupId, host.executionHost, threadId))
          } else {
            router.push(botGroupRouteHref(hostId, groupId, undefined, threadId))
          }
        } else if ('failure' in destination) {
          failure(destination.failure, destination.resolvedHost)
        } else if ('worktreeId' in destination) {
          navigate(destination.worktreeId, destination.paneKey, destination.resolvedHost)
        }
      })()
        .catch((error) => failure(structuredSessionOpenFailure(error)))
        .finally(() => {
          if (visit.attempt === attempt) {
            visit.attempt = undefined
          }
        })
    },
    [
      client,
      hostId,
      hostRouter,
      hostUpdate,
      navigate,
      router,
      showToast,
      worktreeId,
      activeSessionTabIdRef,
      selectedSessionTabIdRef,
      sessionTabsRef,
      pendingSelectionRef,
      hostContext
    ]
  )
}
