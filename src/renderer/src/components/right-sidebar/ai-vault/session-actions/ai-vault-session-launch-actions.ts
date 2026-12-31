import {
  notifyAiVaultSessionNoContinuationContext,
  notifyAiVaultSessionPreparationFailure,
  resolveAiVaultSessionLaunchTargetOrNotify
} from '@/lib/agent-session/resume/history/ai-vault-session-launch-feedback'
import { beginAsyncClipboardCopy, copyClipboardText } from '@/lib/clipboard/copy-clipboard-text'
import { useCallback, useContext, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  ConfirmationDialogContext,
  type ConfirmationDialogContextValue
} from '@/lib/confirmation/confirmation-dialog-context'
import {
  buildAiVaultResumeCopyCommandForWorktree,
  buildAiVaultResumeStartupForWorktree
} from '@/lib/agent-session/resume/history/ai-vault-resume-command'
import {
  historySessionInCurrentFolder,
  historySessionToStart
} from '@/lib/agent-session/resume/history/confirm-old-folder-resume'
import { launchAiVaultSessionAndReveal } from '@/lib/agent-session/resume/history/launch-ai-vault-session-and-reveal'
import { useAppStore } from '@/store/index'
import {
  dropDeletedRemoteResumeCwd,
  prepareAiVaultSessionForCopy,
  prepareAiVaultSessionForTerminalResume
} from '@/lib/agent-session/resume/history/ai-vault-session-resume-preparation'
import { translate } from '@/i18n/i18n'
import { describeAiVaultCliForkFailure, launchAiVaultCliFork } from './ai-vault-session-cli-fork'
import { loadHostPreparedAiVaultContinuation } from './ai-vault-session-continuation'
import {
  canContinueAiVaultSessionInNewSession,
  prepareAiVaultSessionContinuation
} from '../../../../../../shared/ai-vault/resume/ai-vault-session-continuation'
import { isHostPreparedAiVaultHandoff } from '../../../../../../shared/ai-vault/contracts/ai-vault-session-handoff'
import { activateAiVaultStructuredSession } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import { adoptsCliConversations } from '../../../../../../shared/agent-session/view/structured-agent-cli-conversation-adoption'

import { createNonSecureContextUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import { describeAiVaultResumeFailure } from '@/lib/agent-session/resume/history/ai-vault-resume-refusal'
import { resumeAiVaultSessionInNewChat } from '@/lib/agent-session/resume/history/ai-vault-session-resume-in-chat-launch'
import { resolveAiVaultTargetWorkspacePath } from '@/lib/agent-session/resume/history/ai-vault-session-launch-target'
import type {
  AiVaultResumeCommandSession,
  AiVaultResumeStartup
} from '../../../../../../shared/ai-vault/resume/ai-vault-resume-startup'
import type {
  AiVaultAgent,
  AiVaultSession
} from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { AiVaultSessionResumeTargetState } from '@/lib/agent-session/resume/history/ai-vault-session-resume'
import type { AgentSessionContinuationRequest } from '../../../../../../shared/agent-session/conversation-context/agent-session-continuation'

type AiVaultTerminalLaunchStartup = AiVaultResumeStartup &
  Pick<Parameters<typeof launchAiVaultSessionAndReveal>[0], 'aiVaultTitle'>

const sessionToStart = (
  session: AiVaultSession,
  worktreeId: string | undefined,
  confirm: ConfirmationDialogContextValue | null
): Promise<AiVaultSession | null> =>
  historySessionToStart(session, confirm, {
    canHandOff: canContinueAiVaultSessionInNewSession(session, worktreeId)
  })

const confirmThen = (
  confirm: ConfirmationDialogContextValue | null,
  onAgreed: () => void
): ConfirmationDialogContextValue | null =>
  confirm &&
  (async (options) => {
    const agreed = await confirm(options)
    if (agreed) {
      onAgreed()
    }
    return agreed
  })

const prepareContinuation = async (
  target: Parameters<typeof loadHostPreparedAiVaultContinuation>[0]
): Promise<AgentSessionContinuationRequest | null> =>
  isHostPreparedAiVaultHandoff(target.session)
    ? loadHostPreparedAiVaultContinuation(target)
    : prepareAiVaultSessionContinuation(target)

export function useAiVaultSessionLaunchActions({
  activeWorktree,
  activeWorktreeId,
  targetState,
  agentCmdOverrides
}: {
  activeWorktree: Worktree | null
  activeWorktreeId: string | null
  targetState: AiVaultSessionResumeTargetState
  agentCmdOverrides?: Partial<Record<AiVaultAgent, string | null>>
}) {
  const confirm = useContext(ConfirmationDialogContext)
  // An open dialog whose request is null is still saving the conversation on its host.
  const [continuation, setContinuation] = useState<{
    request: AgentSessionContinuationRequest | null
  } | null>(null)
  // Only the latest Hand Off may fill or close the dialog.
  const continuationAttempt = useRef<object | null>(null)

  const buildResumeCommand = useCallback(
    (session: AiVaultSession, worktreeId?: string | null): string =>
      buildAiVaultResumeCopyCommandForWorktree({
        state: useAppStore.getState(),
        worktreeId: worktreeId ?? activeWorktreeId ?? activeWorktree?.id ?? null,
        session,
        commandOverride: agentCmdOverrides?.[session.agent]
      }),
    [activeWorktree?.id, activeWorktreeId, agentCmdOverrides]
  )

  const buildResumeStartup = useCallback(
    (session: AiVaultResumeCommandSession, worktreeId?: string | null) =>
      buildAiVaultResumeStartupForWorktree({
        state: useAppStore.getState(),
        worktreeId: worktreeId ?? activeWorktreeId ?? activeWorktree?.id ?? null,
        session,
        commandOverride: agentCmdOverrides?.[session.agent]
      }),
    [activeWorktree?.id, activeWorktreeId, agentCmdOverrides]
  )

  const copyResumeCommand = useCallback(
    async (session: AiVaultSession, worktreeId?: string | null): Promise<void> => {
      if (session.structuredSession) {
        return
      }
      const targetId = worktreeId ?? activeWorktreeId ?? activeWorktree?.id
      let isCurrent = beginAsyncClipboardCopy()
      let command: string
      try {
        const allowed = await sessionToStart(
          session,
          targetId,
          // Agreeing is a newer request than anything copied while the question was open.
          confirmThen(confirm, () => (isCurrent = beginAsyncClipboardCopy()))
        )
        if (!allowed) {
          return
        }
        const preparedSession = await prepareAiVaultSessionForCopy(
          allowed,
          agentCmdOverrides?.[session.agent]
        )
        if (!isCurrent()) {
          return
        }
        command = buildResumeCommand(preparedSession, worktreeId)
      } catch (error) {
        if (isCurrent()) {
          notifyAiVaultSessionPreparationFailure(error, session.agent)
        }
        return
      }
      await copyClipboardText({
        text: command,
        successMessage: translate(
          'auto.components.right.sidebar.AiVaultPanel.resumeCommandCopied',
          'Resume command copied'
        ),
        failureMessage: translate(
          'auto.components.settings.AgentSkillSetupPanel.failedToCopyCommand',
          'Failed to copy command.'
        )
      })
    },
    [activeWorktree?.id, activeWorktreeId, agentCmdOverrides, buildResumeCommand, confirm]
  )

  const pendingResumes = useRef(new Set<string>())
  const launchInTerminal = useCallback(
    (
      session: AiVaultSession,
      targetWorktreeId: string | undefined,
      prepareStartup: (worktreeId: string) => Promise<AiVaultTerminalLaunchStartup | null>,
      describeFailure: (message: string) => string = (message) => message
    ): void => {
      const targetId = resolveAiVaultSessionLaunchTargetOrNotify({
        sessionFilePath: session.filePath,
        sessionExecutionHostId: session.executionHostId,
        activeWorktreeId: activeWorktreeId ?? activeWorktree?.id ?? null,
        targetWorktreeId,
        targetState
      })
      if (!targetId) {
        return
      }
      // Opening native chat in a new CLI forks a copy. Only resume requests share a launch.
      const pending = session.structuredSession ? null : pendingResumes.current
      const key = JSON.stringify([
        session.executionHostId,
        session.agent,
        session.id,
        targetId.worktreeId
      ])
      if (pending?.has(key)) {
        return
      }
      pending?.add(key)
      void prepareStartup(targetId.worktreeId)
        .then((startup) =>
          startup
            ? launchAiVaultSessionAndReveal(
                { agent: session.agent, worktreeId: targetId.worktreeId, ...startup },
                describeFailure
              )
            : undefined
        )
        .catch((error: unknown) =>
          notifyAiVaultSessionPreparationFailure(error, session.agent, describeFailure)
        )
        .finally(() => pending?.delete(key))
    },
    [activeWorktree?.id, activeWorktreeId, targetState]
  )

  const handleResume = useCallback(
    (session: AiVaultSession, targetWorktreeId?: string): void => {
      if (session.structuredSession) {
        void activateAiVaultStructuredSession(session)
        return
      }
      launchInTerminal(
        session,
        targetWorktreeId,
        async (worktreeId) => {
          const allowed = await sessionToStart(session, worktreeId, confirm)
          if (!allowed) {
            return null
          }
          const prepared = await prepareAiVaultSessionForTerminalResume(allowed)
          return {
            ...buildResumeStartup(await dropDeletedRemoteResumeCwd(prepared), worktreeId),
            aiVaultTitle: {
              title: session.title,
              ...(session.titleKind ? { kind: session.titleKind } : {})
            }
          }
        },
        (message) => describeAiVaultResumeFailure(new Error(message), session.agent)
      )
    },
    [buildResumeStartup, confirm, launchInTerminal]
  )

  // Native chat keeps the conversation it owns; the terminal gets a copy (see the fork builder).
  const handleResumeInNewCli = useCallback(
    (session: AiVaultSession, targetWorktreeId: string): void => {
      const targetId = resolveAiVaultSessionLaunchTargetOrNotify({
        sessionFilePath: session.filePath,
        sessionExecutionHostId: session.executionHostId,
        activeWorktreeId: activeWorktreeId ?? activeWorktree?.id ?? null,
        targetWorktreeId,
        targetState
      })
      if (!targetId) {
        return
      }
      void historySessionToStart(session, confirm)
        .then((allowed) =>
          allowed
            ? launchAiVaultCliFork({ session: allowed, worktreeId: targetId.worktreeId, confirm })
            : undefined
        )
        .catch((error: unknown) =>
          notifyAiVaultSessionPreparationFailure(
            error,
            session.agent,
            describeAiVaultCliForkFailure
          )
        )
    },
    [activeWorktree?.id, activeWorktreeId, confirm, targetState]
  )

  const handleResumeInNewChat = useCallback(
    (session: AiVaultSession, targetWorktreeId?: string): void => {
      if (!adoptsCliConversations(session.agent)) {
        return
      }
      const worktreeId = targetWorktreeId ?? activeWorktreeId ?? activeWorktree?.id ?? null
      if (!worktreeId) {
        toast.error(
          translate(
            'auto.components.right.sidebar.AiVaultPanel.openWorkspaceBeforeResuming',
            'Open a workspace before resuming a session.'
          )
        )
        return
      }
      void resumeAiVaultSessionInNewChat(
        session,
        session.agent,
        worktreeId,
        createNonSecureContextUuid()
      )
    },
    [activeWorktree?.id, activeWorktreeId]
  )

  const handleContinueInNewSession = useCallback(
    (session: AiVaultSession, targetWorktreeId: string): void => {
      const targetId = resolveAiVaultSessionLaunchTargetOrNotify({
        sessionFilePath: session.filePath,
        sessionExecutionHostId: session.executionHostId,
        activeWorktreeId: activeWorktreeId ?? activeWorktree?.id ?? null,
        targetWorktreeId,
        targetState
      })
      if (!targetId) {
        return
      }

      const targetWorkspacePath = resolveAiVaultTargetWorkspacePath(
        targetState,
        targetId.worktreeId
      )
      if (!targetWorkspacePath) {
        toast.error(
          translate(
            'auto.components.right.sidebar.AiVaultPanel.openWorkspaceBeforeResuming',
            'Open a workspace before resuming a session.'
          )
        )
        return
      }
      const target = { session, targetWorktreeId: targetId.worktreeId, targetWorkspacePath }
      const attempt = {}
      continuationAttempt.current = attempt
      setContinuation({ request: null })
      void historySessionInCurrentFolder(session)
        .then((current) => prepareContinuation({ ...target, session: current }))
        .then((request) => {
          if (continuationAttempt.current !== attempt) {
            return
          }
          if (request) {
            setContinuation({ request })
            return
          }
          setContinuation(null)
          notifyAiVaultSessionNoContinuationContext()
        })
        .catch((error: unknown) => {
          if (continuationAttempt.current === attempt) {
            setContinuation(null)
            notifyAiVaultSessionPreparationFailure(error, session.agent)
          }
        })
    },
    [activeWorktree?.id, activeWorktreeId, targetState]
  )

  const handleContinuationDialogOpenChange = useCallback((open: boolean): void => {
    if (!open) {
      continuationAttempt.current = null
      setContinuation(null)
    }
  }, [])

  return {
    buildResumeStartup,
    copyResumeCommand,
    handleResume,
    handleResumeInNewCli,
    handleResumeInNewChat,
    handleContinueInNewSession,
    continuationOpen: continuation !== null,
    continuationRequest: continuation?.request ?? null,
    handleContinuationDialogOpenChange
  }
}
