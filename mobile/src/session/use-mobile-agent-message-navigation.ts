import { useCallback, useMemo, useRef } from 'react'
import type { ToastContent } from '../components/feedback/toast-content'
import { useHostUpdateToast } from '../host-update-notice/HostUpdateNotice'
import { botGroupRouteHref } from '../bots/bot-group-room-host'
import { useWorkspaceRouteHandoff } from '../navigation/workspace-route-handoff'
import { recomputeOn } from '../hooks/recompute-on'
import { useFocusEffect } from 'expo-router'
import type { AgentMessageSource } from '../../../src/shared/agent-session/journal/agent-session-message-source'
import {
  structuredSessionOpenFailure,
  type StructuredSessionOpenFailure
} from '../../../src/shared/agent-session/view/open-structured-agent-session'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { mobileStructuredSessionOpenMessage } from './native-chat/agent-session/mobile-structured-session-open-message'
import { openMobileStructuredSession } from './native-chat/agent-session/open-mobile-structured-session'
import { openMobileAgentMessageTerminal } from './tabs/mobile-agent-message-terminal'
import type { MobileSessionKeyboardStateModel } from '../terminal/session/input-controls/use-mobile-session-keyboard-state'
import { chatPaneKey } from '../../../src/shared/agent-session/view/structured-agent-session-projection'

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
  navigate: (worktreeId: string, paneKey: string) => void,
  sourceKey: string,
  showToast: (toast: string | ToastContent, duration?: number) => void,
  {
    hostId,
    worktreeId,
    activeSessionTabIdRef,
    selectedSessionTabIdRef,
    sessionTabsRef,
    pendingSelectionRef
  }: MobileAgentMessageNavigationScope
) {
  // A chat only a newer Orca on this computer reopens says so as the shared update line.
  const hostUpdate = useHostUpdateToast()
  const router = useWorkspaceRouteHandoff()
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
      const failure = (outcome: StructuredSessionOpenFailure) => {
        if (current()) {
          showToast(
            {
              message: mobileStructuredSessionOpenMessage(
                outcome.reason,
                sender.name ?? '',
                outcome.surface,
                outcome.workspaceKind,
                hostUpdate.message
              ),
              // Only an update reopens it: the shared notice's Update.
              action: outcome.reason === 'unsupported' ? hostUpdate.action : null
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
        const result = await openMobileStructuredSession({
          client,
          current: () => current() && Date.now() < deadline,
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
        if (!current()) {
          return
        }
        if (Date.now() >= deadline) {
          failure({ reason: 'unreachable', beforeEffects: false })
          return
        }
        if (result.kind === 'opened') {
          navigate(result.target.worktreeId, chatPaneKey(result.target.sessionId))
        } else if (result.kind === 'room') {
          router.push(botGroupRouteHref(hostId, result.groupId, undefined, result.threadId))
        } else if (result.kind === 'terminal') {
          const destination = await openMobileAgentMessageTerminal(
            client,
            result.handle,
            current,
            deadline
          )
          if ('failure' in destination) {
            failure(destination.failure)
          } else if (current()) {
            navigate(destination.worktreeId, destination.paneKey)
          }
        } else if (result.kind === 'failed') {
          failure(result.failure)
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
