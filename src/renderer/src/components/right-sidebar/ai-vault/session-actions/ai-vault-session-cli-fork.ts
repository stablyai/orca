import type { ConfirmationDialogContextValue } from '@/lib/confirmation/confirmation-dialog-context'
import { confirmNativeChatCliForkQueuedPrompts } from '@/components/tab-bar/session-actions/native-chat-cli-fork-queued'
import { isKnownBotOrWorkerChat } from '@/components/tab-bar/session-actions/tab-session-history-switch'
import { claimNativeChatCliFork } from '@/components/tab-bar/session-actions/native-chat-cli-fork-pending'
import { translate } from '@/i18n/i18n'
import {
  assertAiVaultCopiedSessionLaunchAllowed,
  buildAiVaultCliForkStartupForWorktree,
  captureAiVaultCliForkOwner,
  conversationHostUnavailableError,
  readAiVaultCliForkLaunchSettings
} from '@/lib/agent-session/resume/history/ai-vault-session-fork-startup'
import {
  aiVaultCliForkHostTooOldMessage,
  dropDeletedRemoteResumeCwd,
  prepareAiVaultSessionForFork
} from '@/lib/agent-session/resume/history/ai-vault-session-resume-preparation'
import { isAiVaultOwnershipRefusal } from '@/lib/agent-session/resume/history/ai-vault-resume-refusal'
import { hostCopyMessageText } from '@/lib/host-copy/host-copy-text'
import { launchAiVaultSessionAndReveal } from '@/lib/agent-session/resume/history/launch-ai-vault-session-and-reveal'
import { compactIpcErrorMessage } from '@/runtime/errors/ipc-error'
import {
  onRuntimeEnvironmentsRetired,
  onRuntimeEnvironmentRevisionsChanged
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { matchesWebSessionIntentOwner } from '@/runtime/web-session-tabs-sync/identity/web-runtime-session-environment'
import { useAppStore } from '@/store/index'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  getAgentForkArgv,
  agentForksThroughChat
} from '../../../../../../shared/agent-launch/startup/agent-resume-argv'
import { isResumableTuiAgent } from '../../../../../../shared/agent-session/lifecycle/agent-session-resume'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { getAiVaultAgentProviderSession } from '../../../../../../shared/ai-vault/resume/ai-vault-resume-startup'

/** Offer a CLI copy only for native-owned sessions with a chat copy route or buildable CLI command (Pi needs a file). */
export function aiVaultSessionCliForkWorktreeId(
  session: Pick<AiVaultSession, 'agent' | 'sessionId' | 'filePath' | 'structuredSession'> &
    Partial<Pick<AiVaultSession, 'executionHostId'>>,
  resume: { worktreeId: string | null | undefined; disabled: boolean }
): string | null {
  if (
    !session.structuredSession ||
    (session.structuredSession.noTerminalCopy ??
      isKnownBotOrWorkerChat(
        session.structuredSession.workspaceId,
        session.structuredSession.sessionId,
        session.executionHostId ?? LOCAL_EXECUTION_HOST_ID
      )) ||
    resume.disabled ||
    !resume.worktreeId
  ) {
    return null
  }
  // A copy made through the chat is of what it runs now, never of a conversation it has left.
  const copiesThroughChat =
    agentForksThroughChat(session.agent) && session.structuredSession.agent === undefined
  const providerSession = getAiVaultAgentProviderSession(session)
  return providerSession &&
    isResumableTuiAgent(session.agent) &&
    (copiesThroughChat || getAgentForkArgv(session.agent, providerSession))
    ? resume.worktreeId
    : null
}

/** Older host guards reject forks as second writers; ask for an update on that refusal. */
export function describeAiVaultCliForkFailure(message: string): string {
  const code = compactIpcErrorMessage(message)
  return isAiVaultOwnershipRefusal(message)
    ? aiVaultCliForkHostTooOldMessage()
    : hostCopyMessageText(code ?? message)
}

/** Confirm queued prompts, fork a chat-owned history row, and hold the shared claim through launch. */
export async function launchAiVaultCliFork(args: {
  session: AiVaultSession
  worktreeId: string
  confirm: ConfirmationDialogContextValue | null
}): Promise<void> {
  const { session, worktreeId, confirm } = args
  const owner = captureAiVaultCliForkOwner(session.executionHostId)
  const initialState = useAppStore.getState()
  assertAiVaultCopiedSessionLaunchAllowed({ state: initialState, worktreeId, session })
  const chatSessionId = session.structuredSession?.sessionId
  const hostScope = session.executionHostId ?? LOCAL_EXECUTION_HOST_ID
  const controller = new AbortController()
  const releaseClaim = chatSessionId
    ? claimNativeChatCliFork(
        { executionHostScope: hostScope, sessionId: chatSessionId },
        controller
      )
    : () => {}
  if (!releaseClaim) {
    return
  }
  const retire = (ids: readonly string[]) => {
    if (owner && ids.includes(owner.environmentId)) {
      controller.abort()
    }
  }
  const stopRetirement = onRuntimeEnvironmentsRetired(retire)
  const stopRevision = onRuntimeEnvironmentRevisionsChanged(retire)
  try {
    // Keep the unary settings read without signal so manual disconnect surfaces its human-readable message.
    const settings = await readAiVaultCliForkLaunchSettings({
      owner,
      localSettings: initialState.settings
    })
    if (controller.signal.aborted || (owner && !matchesWebSessionIntentOwner(owner))) {
      throw conversationHostUnavailableError()
    }
    if (chatSessionId) {
      const confirmed = await confirmNativeChatCliForkQueuedPrompts({
        sessionId: chatSessionId,
        executionHostScope: hostScope,
        pairingRevision: owner?.pairingRevision,
        signal: controller.signal,
        confirm
      })
      if (!confirmed && !controller.signal.aborted) {
        return
      }
      if (controller.signal.aborted || (owner && !matchesWebSessionIntentOwner(owner))) {
        throw conversationHostUnavailableError()
      }
    }
    const prepared = await prepareAiVaultSessionForFork(session)
    const target = await dropDeletedRemoteResumeCwd(prepared.session)
    const startup = buildAiVaultCliForkStartupForWorktree({
      state: useAppStore.getState(),
      worktreeId,
      session: target,
      copied: prepared.copied,
      owner,
      settings
    })
    if (!startup) {
      throw new Error(
        translate(
          'auto.components.right.sidebar.AiVaultPanel.resumeInNewCliUnavailable',
          'This session cannot be opened in the CLI.'
        )
      )
    }
    await launchAiVaultSessionAndReveal(
      { agent: session.agent, worktreeId, ...startup },
      describeAiVaultCliForkFailure
    )
  } finally {
    stopRetirement()
    stopRevision()
    releaseClaim()
  }
}
