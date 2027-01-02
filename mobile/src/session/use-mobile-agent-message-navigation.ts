import type { MobileSessionGroups } from './mobile-session-groups'
import { useCallback, useMemo, useRef } from 'react'
import type { ToastContent } from '../components/feedback/toast-content'
import { useHostUpdateToast } from '../host-update-notice/HostUpdateNotice'
import {
  mobileAgentHostKey,
  UNRESOLVED_MOBILE_AGENT_HOST
} from '../agents/mobile-agent-host-context'
import { botGroupRouteHref } from '../bots/bot-group-room-host'
import { useRouteHandoff } from '../navigation/route-handoff'
import { useWorkspaceExecutionHost } from '../navigation/workspace-execution-host'
import { useOptionalRpcClientContext } from '../transport/connection/rpc-client-context-contract'
import { useOpenMobileSession } from './use-open-mobile-session'
import { recomputeOn } from '../hooks/recompute-on'
import { useFocusEffect } from 'expo-router'
import type { AgentMessageSource } from '#shared/agent-session/journal/agent-session-message-source'
import {
  structuredSessionOpenFailure,
  type StructuredSessionOpenFailure
} from '#shared/agent-session/view/open-structured-agent-session'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { mobileStructuredSessionOpenMessage } from './native-chat/agent-session/mobile-structured-session-open-message'
import { openMobileWorkerSession } from './native-chat/agent-session/open-mobile-worker-session'
import { dropLaunchedSelection } from './tabs/pending-session-selection'

export type MobileAgentMessageNavigationScope = Pick<
  MobileSessionGroups,
  'route' | 'tabState' | 'selection'
>

export function useMobileAgentMessageNavigation(
  client: RpcClient | null,
  navigate: (worktreeId: string, paneKey: string) => void,
  sourceKey: string,
  showToast: (toast: string | ToastContent, duration?: number) => void,
  {
    route: { hostId, worktreeId },
    tabState: { activeSessionTabIdRef, selectedSessionTabIdRef, sessionTabsRef },
    selection: { pendingSelectionRef }
  }: MobileAgentMessageNavigationScope
) {
  // A chat only a newer Orca on this computer reopens says so as the shared update line.
  const hostUpdate = useHostUpdateToast()
  const router = useRouteHandoff()
  const executionHost = useWorkspaceExecutionHost()
  const clients = useOptionalRpcClientContext()
  const openSession = useOpenMobileSession()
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
      dropLaunchedSelection(pendingSelectionRef)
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
        redirected = false,
        failureHostScope?: string
      ) => {
        if (current()) {
          showToast(
            {
              message: mobileStructuredSessionOpenMessage(
                outcome.reason,
                sender.name ?? '',
                outcome.surface,
                outcome.workspaceKind,
                redirected ? undefined : hostUpdate.message,
                failureHostScope ??
                  (redirected
                    ? UNRESOLVED_MOBILE_AGENT_HOST
                    : (client?.getHostScope?.() ?? mobileAgentHostKey(hostId, executionHost)))
              ),
              // Only an update reopens it: the shared notice's Update.
              action: !redirected && outcome.reason === 'unsupported' ? hostUpdate.action : null
            },
            3000
          )
        }
      }
      void (async () => {
        if (!client || client.getState() !== 'connected') {
          failure({ reason: 'unreachable', beforeEffects: false })
          return
        }
        const known = sessionTabsRef.current.find(
          (tab) => tab.type === 'agent-session' && tab.sessionId === sender.party.orcaSessionId
        )
        const result = await openMobileWorkerSession(
          { client, current, hostId, executionHost, getAllClients: clients?.getAllClients },
          {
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
        )
        if (!current()) {
          return
        }
        if ('session' in result) {
          if (result.redirected) {
            openSession(result.session)
          } else {
            navigate(result.session.worktreeId, result.session.paneKey)
          }
        } else if ('room' in result) {
          const { groupId, threadId } = result.room
          router.push(
            botGroupRouteHref(
              result.directHostId ?? hostId,
              groupId,
              result.directHostId ? undefined : executionHost,
              threadId
            )
          )
        } else {
          failure(result.failure, result.redirected, result.hostScope)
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
      clients,
      executionHost,
      openSession,
      hostId,
      hostUpdate,
      navigate,
      router,
      showToast,
      worktreeId,
      activeSessionTabIdRef,
      selectedSessionTabIdRef,
      sessionTabsRef,
      pendingSelectionRef
    ]
  )
}
