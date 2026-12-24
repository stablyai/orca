import type { ConfirmationDialogContextValue } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { confirmNativeChatCliForkQueuedPrompts } from '@/components/tab-bar/session-actions/native-chat-cli-fork-queued'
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
import {
  aiVaultSessionForkable,
  type SessionForkSource
} from '@/lib/agent-session/resume/cli-fork/session-fork-picker-rows'
import { isAiVaultOwnershipRefusal } from '@/lib/agent-session/resume/history/ai-vault-resume-refusal'
import { launchAiVaultSessionAndReveal } from '@/lib/agent-session/resume/history/launch-ai-vault-session-and-reveal'
import { compactIpcErrorMessage } from '@/runtime/errors/ipc-error'
import {
  onRuntimeEnvironmentsRetired,
  onRuntimeEnvironmentRevisionsChanged
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { matchesWebSessionIntentOwner } from '@/runtime/web-session-tabs-sync/identity/web-runtime-session-environment'
import { useAppStore } from '@/store/index'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import type { LaunchSource } from '../../../../../../shared/telemetry/schemas/telemetry-property-schemas'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import '@/lib/agent-session/resume/history/ai-vault-resume-command'

/** Offer a CLI copy only for native-owned sessions with a chat copy route or buildable CLI command (Pi needs a file). */
export function aiVaultSessionCliForkWorktreeId(
  session: Pick<AiVaultSession, 'agent' | 'sessionId' | 'filePath' | 'structuredSession'>,
  resume: { worktreeId: string | null | undefined; disabled: boolean }
): string | null {
  if (!session.structuredSession || resume.disabled || !resume.worktreeId) {
    return null
  }
  return aiVaultSessionForkable(session) ? resume.worktreeId : null
}

/** Older host guards reject forks as second writers; ask for an update on that refusal. */
export function describeAiVaultCliForkFailure(message: string): string {
  const code = compactIpcErrorMessage(message)
  return isAiVaultOwnershipRefusal(message) ? aiVaultCliForkHostTooOldMessage() : (code ?? message)
}

async function prepareForkSource(source: SessionForkSource) {
  if (source.kind === 'unlisted') {
    return { session: source.session, copied: false as const }
  }
  const { session, copied } = await prepareAiVaultSessionForFork(source.session)
  return { session: await dropDeletedRemoteResumeCwd(session), copied }
}

/** Confirm a chat's queued prompts, fork the source, and hold the chat's shared claim through launch. */
export async function launchAiVaultCliFork(args: {
  source: SessionForkSource
  worktreeId: string
  confirm: ConfirmationDialogContextValue | null
  targetGroupId?: string
  launchSource?: LaunchSource
}): Promise<void> {
  const { source, worktreeId, confirm, targetGroupId, launchSource } = args
  const { session } = source
  const owner = captureAiVaultCliForkOwner(session.executionHostId)
  const initialState = useAppStore.getState()
  if (source.kind === 'history-row') {
    assertAiVaultCopiedSessionLaunchAllowed({
      state: initialState,
      worktreeId,
      session: source.session
    })
  }
  const chatSessionId =
    source.kind === 'history-row' ? source.session.structuredSession?.sessionId : undefined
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
        confirmLabel: translate(
          'auto.components.right.sidebar.AiVaultSessionRow.resumeInNewCli',
          'Resume in New Terminal'
        ),
        confirm
      })
      if (!confirmed && !controller.signal.aborted) {
        return
      }
      if (controller.signal.aborted || (owner && !matchesWebSessionIntentOwner(owner))) {
        throw conversationHostUnavailableError()
      }
    }
    const prepared = await prepareForkSource(source)
    const startup = buildAiVaultCliForkStartupForWorktree({
      ...prepared,
      state: useAppStore.getState(),
      worktreeId,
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
      { agent: session.agent, worktreeId, targetGroupId, launchSource, ...startup },
      describeAiVaultCliForkFailure
    )
  } finally {
    stopRetirement()
    stopRevision()
    releaseClaim()
  }
}
