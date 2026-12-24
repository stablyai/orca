import { toast } from 'sonner'
import { agentActionSender } from '@/lib/workspace/ownership/owner-agent-action'
import { parseRoutableExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { agentLabel } from '../../../../../../shared/ai-vault/session-display/ai-vault-session-filters'
import { CLI_CONVERSATION_ADOPTING_AGENTS } from '../../../../../../shared/agent-session/view/structured-agent-cli-conversation-adoption'
import type { CliConversationRowAgent } from '../../../../../../shared/agent-session/view/structured-agent-cli-conversation-adoption'
import { hasRuntimeRpcErrorCode } from '../../../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import { isLegacySharedCodexHome } from '../../../../../../shared/ai-vault/resume/ai-vault-resume-preparation'
import { prepareAiVaultSessionForResume } from '@/lib/agent-session/resume/history/ai-vault-session-resume-preparation'
import { adoptAgentSessionLaunchVerdict } from '@/lib/agent-session/launch/routing/agent-session-launch-plan'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import {
  beginStructuredAgentSessionProvisionalLaunch,
  structuredLaunchOwner
} from '@/lib/agent-session/structured-agent-session-provisional-tab'
import { admitStructuredLaunchOnHost } from '@/lib/agent-session/launch/structured-agent-session-host-admission'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import { cliConversationExitGuidance } from '@/lib/agent-session/resume/history/cli-conversation-exit-guidance'
import { activateAiVaultStructuredSession } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import {
  isWorkerTaskOpenRefusal,
  workerTaskOpenToastMessage
} from '@/components/tab-bar/session-actions/cli-chat-resume-worker-guard'
import {
  structuredLaunchConversationOwner,
  structuredLaunchFailure
} from '@/lib/agent-session/launch/structured-agent-session-launch-failure'
import { agentSessionWriteFailureText } from '@/components/native-chat/messages/notices/agent-session-write-notice-text'
import { workspaceHasSleepingAgentSessions } from '@/lib/workspace/activation/worktree-agent-activation-gate'
import { resolveWebSessionVisibleTabId } from '@/runtime/web-session-tabs-sync/navigation/web-session-focus-intent'
import { watchChatOpenIntent } from '@/lib/agent-session/open/chat-open-intent'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'

import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import type { StructuredAgentLaunchSettlement } from '@/lib/agent-session/launch/continuation/structured-agent-launch-settlement'
import type { NativeChatComposerFocusIntent } from '@/components/native-chat/composer/focus/native-chat-composer-focus-intent'

/** A chat the resumed one takes the place of: it opens right after that tab. */
export type AiVaultChatReplacement = {
  afterTabId: string
  /** Told the new tab's id once it opens. */
  focusIntent: NativeChatComposerFocusIntent
  /** Returns false once the user navigated away so delayed preparation never steals focus. */
  current?: () => boolean
  /** Called once; null means no launch began. Return true to suppress the already-handled failure toast. */
  onSettled: (settlement: StructuredAgentLaunchSettlement | null) => boolean
}

export function activateAiVaultResumeWorkspace(
  workspaceId: string,
  executionHostId?: ExecutionHostId
): boolean {
  return (
    activateAndRevealWorkspace(workspaceId, executionHostId ? { executionHostId } : undefined) !==
    false
  )
}

/** Adopt through the eligibility verdict; silent terminal fallback would hide actionable refusals. */
export async function resumeAiVaultSessionInNewChat(
  session: AiVaultSession | { executionHostId: ExecutionHostId; sessionId: string; prepared: true },
  rowAgent: CliConversationRowAgent,
  worktreeId: string,
  requestId: string,
  replacing?: AiVaultChatReplacement
): Promise<StructuredAgentLaunchSettlement | null> {
  try {
    const recordingHost = parseRoutableExecutionHostId(session.executionHostId)
    // The owner listener already verified the prepared session's exact workspace and host.
    const workspaceOwner = structuredLaunchOwner(
      {
        route: 'structured-native-chat',
        executionHostId: 'prepared' in session ? session.executionHostId : undefined
      },
      worktreeId
    )
    if (
      !recordingHost ||
      recordingHost.kind === 'ssh' ||
      workspaceOwner?.executionHostId !== recordingHost.id
    ) {
      throw new Error('The conversation workspace is no longer on its recording host.')
    }
    const executionHostId = recordingHost.id
    // Only legacy shared homes need readying; the create picks the account, and its refusal names the owning chat.
    const fromLegacyHome = !('prepared' in session) && isLegacySharedCodexHome(session.codexHome)
    const prepared = fromLegacyHome ? prepareAiVaultSessionForResume(session) : session
    const send =
      !replacing && !('prepared' in session) && agentActionSender(worktreeId, executionHostId)
    if (send) {
      const { sessionId } = await prepared
      await send({ action: 'resume', agent: rowAgent, sessionId }, requestId)
      return null
    }
    const intent = replacing ? undefined : watchChatOpenIntent()
    let stopIntentOnReturn = true
    try {
      const [preparedSession, agent] = await Promise.all([
        prepared,
        adoptingAgentOnHost(rowAgent, worktreeId, executionHostId)
      ])
      if (replacing?.current?.() === false) {
        replacing.onSettled(null)
        return null
      }
      if (intent?.moved()) {
        return null
      }
      const plan = adoptAgentSessionLaunchVerdict({
        route: 'structured-native-chat',
        requestId,
        agent,
        worktreeId,
        executionHostId,
        resumeFrom: { providerSessionId: preparedSession.sessionId }
      })
      const selection = useAppStore.getState()
      const waitForCreate = workspaceHasSleepingAgentSessions(selection, worktreeId)
      let openedTabId: string | null = null
      let dropOpenedTab = false
      const dropChat = (): void => {
        dropOpenedTab = true
        if (openedTabId) {
          const tabId = openedTabId
          openedTabId = null
          useAppStore.getState().closeUnifiedTab(tabId)
        }
      }
      const launch = beginStructuredAgentSessionProvisionalLaunch({
        plan,
        hooks: {},
        ...(replacing
          ? {
              afterTabId: replacing.afterTabId,
              focusIntent: replacing.focusIntent,
              ...(replacing.current ? { canOpenAdmitted: replacing.current } : {})
            }
          : {
              canOpenAdmitted: () => !intent?.moved(),
              onTabOpenSettled: (tabId) => {
                openedTabId = tabId
                if (dropOpenedTab) {
                  dropChat()
                }
              }
            }),
        beforeOpen: waitForCreate
          ? undefined
          : () => {
              if (replacing?.current?.() === false || intent?.moved()) {
                return false
              }
              if (
                useAppStore.getState().activeWorktreeId !== worktreeId ||
                structuredLaunchOwner({ route: 'structured-native-chat' }, worktreeId)
                  ?.executionHostId !== executionHostId
              ) {
                const activate = () => activateAiVaultResumeWorkspace(worktreeId, executionHostId)
                return intent ? intent.navigate(activate) : activate()
              }
              return true
            }
      })
      if (!launch) {
        replacing?.onSettled(null)
        return null
      }
      stopIntentOnReturn = false
      const settlement = await launch.settlement
      const moved = intent?.moved() ?? false
      intent?.stop()
      const state = useAppStore.getState()
      const selectionUnchanged =
        state.activeWorktreeId === selection.activeWorktreeId &&
        state.activeWorkspaceExecutionHostId === selection.activeWorkspaceExecutionHostId &&
        state.activeView === selection.activeView &&
        state.worktreeNavHistory === selection.worktreeNavHistory &&
        state.worktreeNavHistoryIndex === selection.worktreeNavHistoryIndex &&
        resolveWebSessionVisibleTabId(state, selection.activeWorktreeId ?? '') ===
          resolveWebSessionVisibleTabId(selection, selection.activeWorktreeId ?? '')
      if (
        waitForCreate &&
        settlement.kind === 'structured' &&
        !moved &&
        state.activeWorktreeId !== worktreeId &&
        selectionUnchanged
      ) {
        activateAiVaultResumeWorkspace(worktreeId, executionHostId)
      }
      const handled = replacing?.onSettled(settlement) === true
      if (settlement.kind === 'failed' && !settlement.notified && !handled) {
        const owner = !replacing && structuredLaunchConversationOwner(settlement.error)
        if (owner) {
          if (
            moved ||
            (waitForCreate && selection.activeWorktreeId !== worktreeId && !selectionUnchanged)
          ) {
            dropChat()
            return settlement
          }
          const openOwner = async (): Promise<void> => {
            const opened = await activateAiVaultStructuredSession(
              { structuredSession: owner },
              { retry: openOwner, onSuperseded: dropChat },
              workspaceOwner.target
            )
            if (opened) {
              dropChat()
            }
          }
          return await openOwner().then(() => settlement)
        }
        notifyAiVaultSessionResumeInChatFailure(settlement.error, rowAgent)
      }
      return settlement
    } finally {
      if (stopIntentOnReturn) {
        intent?.stop()
      }
    }
  } catch (error) {
    notifyAiVaultSessionResumeInChatFailure(error, rowAgent)
    replacing?.onSettled(null)
    return null
  }
}

/** Try chats until one is not refused; an unreachable host keeps the requested chat so its launch reports the error. */
export async function adoptingAgentOnHost(
  rowAgent: CliConversationRowAgent,
  worktreeId: string,
  executionHostId?: ExecutionHostId
): Promise<TuiAgent> {
  const [first, ...rest] = CLI_CONVERSATION_ADOPTING_AGENTS[rowAgent]
  const owner = structuredLaunchOwner(
    { route: 'structured-native-chat', ...(executionHostId ? { executionHostId } : {}) },
    worktreeId
  )
  const selector = toRuntimeWorktreeSelector(worktreeId)
  let agent: TuiAgent = first
  for (const next of rest) {
    if (
      !owner ||
      (await admitStructuredLaunchOnHost(owner.target, selector, agent)).kind !== 'declined'
    ) {
      return agent
    }
    agent = next
  }
  return agent
}

/** Ownership conflicts and missing account-home conversations need actionable errors, not generic terminal preparation failures. */
function notifyAiVaultSessionResumeInChatFailure(
  error: unknown,
  rowAgent: CliConversationRowAgent
): void {
  const failure = structuredLaunchFailure(error)
  if (
    hasRuntimeRpcErrorCode(error, 'agent_session_conflict') ||
    failure?.code === 'agent_session_conflict'
  ) {
    toast.error(
      failure?.details?.reason === 'conversationHeldElsewhere' && !failure.owner
        ? cliConversationExitGuidance(rowAgent)
        : translate(
            'auto.components.right.sidebar.AiVaultPanel.resumeInChatConflict',
            'Another chat is already holding this conversation.'
          )
    )
    return
  }
  if (isWorkerTaskOpenRefusal(failure)) {
    toast.error(workerTaskOpenToastMessage())
    return
  }
  if (
    failure?.code === 'agent_session_identity_required' &&
    failure.details?.reason === 'transcriptNotFound'
  ) {
    toast.error(
      translate(
        'components.native-chat.resumeInNewChat.notSavedYet',
        "{{agent}} hasn't saved this conversation yet. Try again after it replies.",
        { agent: agentLabel(rowAgent) }
      )
    )
    return
  }
  // The host refuses this before any chat opens, so the toast says where it was saved.
  if (failure?.code === 'agent_session_identity_required' && failure.details?.otherFolder) {
    toast.error(agentSessionWriteFailureText(failure, 'read-history'))
    return
  }
  if (
    failure?.code === 'agent_session_identity_required' ||
    hasRuntimeRpcErrorCode(error, 'agent_session_identity_required')
  ) {
    toast.error(
      translate(
        'auto.components.right.sidebar.AiVaultPanel.resumeInChatTranscriptMissing',
        "This conversation's history could not be loaded, so it cannot be resumed in chat."
      )
    )
    return
  }
  toast.error(
    translate(
      'auto.components.right.sidebar.AiVaultPanel.resumeInChatFailed',
      'Could not resume this session in a new chat.'
    )
  )
}
