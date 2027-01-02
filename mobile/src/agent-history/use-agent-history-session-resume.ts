import { useCallback, useRef, useState } from 'react'
import { useHostUpdateToast } from '../host-update-notice/HostUpdateNotice'
import { openMobileAgentHistoryChat } from './open-mobile-agent-history-chat'
import { mobileStructuredSessionOpenMessage } from '../session/native-chat/agent-session/mobile-structured-session-open-message'
import { useResumedHistoryTerminalOpener } from './open-resumed-history-terminal'
import { mobileAgentHostKey } from '../agents/mobile-agent-host-context'
import { useWorkspaceExecutionHost } from '../navigation/workspace-execution-host'
import { useWorkspaceRouteHandoff } from '../navigation/workspace-route-handoff'
import { aiVaultResumeRefusalText } from './ai-vault-resume-preparation'
import {
  createHistoryResumeMutations,
  resumeHistorySessionInTerminal
} from './resume-history-session'
import { triggerError, triggerSelection } from '../platform/haptics/haptics'
import type * as AiVault from '#shared/ai-vault/contracts/ai-vault-types'
import { useTransientToast } from '../components/feedback/TransientToast'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../transport/connection/connection-state'
import type { Worktree } from '../worktree/workspace-list/workspace-list-types'
import { getLiveWorktreeDisplayName } from '../worktree/row-presentation/worktree-display-name'
import type { MobileResumeOperationOwnership } from './use-mobile-resume-operation-ownership'

/** History's Resume: the session's own chat when one holds it, else a terminal the host prepared. */
export function useAgentHistorySessionResume({
  hostId,
  worktreeId,
  origin,
  client,
  connState,
  worktrees,
  claimResumeOwnership
}: {
  hostId: string
  worktreeId: string
  origin: string
  client: RpcClient | null
  connState: ConnectionState
  worktrees: readonly Worktree[]
  claimResumeOwnership: () => MobileResumeOperationOwnership
}) {
  const t = useMobileTranslation()
  const executionHost = useWorkspaceExecutionHost()
  // Use handoff, not useRouter: resumed session is a native route outside this single-document page.
  const router = useWorkspaceRouteHandoff()
  // A chat only a newer Orca on this computer reopens says so as the shared update line.
  const hostUpdateLine = useHostUpdateToast(hostId).message
  const openResumedTerminal = useResumedHistoryTerminalOpener(hostId, worktreeId)
  const [resumingSessionId, setResumingSessionId] = useState<string | null>(null)
  const [resumeMessage, setResumeMessage] = useState<string | null>(null)
  const { message: resumeToast, showToast: showResumeToast } = useTransientToast()
  const resumeLaunchInFlightRef = useRef(false)
  const resumeMutationRegistryRef = useRef(createHistoryResumeMutations())
  // Hand-off shares the row spinner and the one-at-a-time guard.
  const setBusySessionId = useCallback((sessionId: string | null) => {
    resumeLaunchInFlightRef.current = sessionId !== null
    setResumingSessionId(sessionId)
  }, [])
  const isBusy = useCallback(() => resumeLaunchInFlightRef.current, [])

  const onResumeSession = useCallback(
    async (session: AiVault.AiVaultSession): Promise<void> => {
      if (resumeLaunchInFlightRef.current) {
        return
      }
      if (!client || connState !== 'connected') {
        showResumeToast(
          t('common.loadError.unreachable', "Couldn't reach your computer. Try again.")
        )
        triggerError()
        return
      }

      const { assertCurrentOwner, isStillShown, isTopRoute } = claimResumeOwnership()
      resumeLaunchInFlightRef.current = true
      setResumingSessionId(session.id)
      setResumeMessage(null)
      triggerSelection()
      try {
        if (
          await openMobileAgentHistoryChat({
            client,
            session,
            hostId,
            workspaceName: (id) => getLiveWorktreeDisplayName(worktrees, id),
            assertCurrentOwner,
            // Pushed, so Back returns to the list and its search.
            opened: (href) => router.push(href),
            failed: (reason, workspaceKind) => {
              triggerError()
              const message = mobileStructuredSessionOpenMessage(
                reason,
                session.agent,
                undefined,
                workspaceKind,
                hostUpdateLine,
                client.getHostScope?.() ?? mobileAgentHostKey(hostId, executionHost)
              )
              const showMessage =
                reason === 'workspace-missing' ? showResumeToast : setResumeMessage
              showMessage(message)
            }
          })
        ) {
          return
        }
        if (!session.sessionId) {
          setResumeMessage(
            t('agentHistory.panel.missingResumeId', 'This thread is missing a resume id.')
          )
          triggerError()
          return
        }
        const resumed = await resumeHistorySessionInTerminal({
          client,
          session,
          worktreeId,
          worktrees,
          mutations: resumeMutationRegistryRef.current,
          assertCurrentOwner
        })
        if (resumed.status === 'blocked') {
          setResumeMessage(resumed.message)
          triggerError()
          return
        }
        // The host accepted the resume, maybe after a reconnect; only leaving or covering this screen stops navigation.
        if (!isStillShown()) {
          return
        }
        if (isTopRoute()) {
          openResumedTerminal({
            worktreeId: resumed.worktreeId,
            workspaceName: getLiveWorktreeDisplayName(worktrees, resumed.worktreeId),
            resumed: resumed.terminal,
            fromSession: origin === 'session' && resumed.worktreeId === worktreeId
          })
        } else {
          setResumeMessage(t('agentHistory.panel.sessionQueued', 'Agent thread queued.'))
        }
      } catch (err) {
        triggerError()
        setResumeMessage(
          err instanceof Error
            ? (aiVaultResumeRefusalText(err.message, session.agent) ?? err.message)
            : t('agentHistory.panel.resumeFailed', 'Failed to resume thread.')
        )
      } finally {
        resumeLaunchInFlightRef.current = false
        setResumingSessionId(null)
      }
    },
    [
      client,
      connState,
      executionHost,
      hostId,
      hostUpdateLine,
      origin,
      openResumedTerminal,
      router,
      worktreeId,
      worktrees,
      claimResumeOwnership,
      showResumeToast,
      t
    ]
  )

  return {
    onResumeSession,
    resumingSessionId,
    resumeMessage,
    setResumeMessage,
    resumeToast,
    showResumeToast,
    setBusySessionId,
    isBusy
  }
}
