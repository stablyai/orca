import type { ConfirmationDialogContextValue } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { getStructuredAgentSessionPendingSends } from '@/components/native-chat/session/structured/delivery/structured-agent-session-pending-sends'
import { translate } from '@/i18n/i18n'
import { conversationHostUnavailableError } from '@/lib/agent-session/resume/history/ai-vault-session-fork-startup'
import { readIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  RuntimeConnectionChangedBeforeSendError,
  RuntimeRpcCallError
} from '@/runtime/rpc/calls/runtime-rpc-result'
import { isRuntimeEnvironmentPairingChangedError } from '@/runtime/rpc/environment-revisions/runtime-environment-pairing-refresh'
import type {
  AgentSessionHistoryPage,
  AgentSessionHistoryResult
} from '../../../../../shared/agent-session/agent-session-wire'
import { handedOffQueuedMessageIds } from '../../../../../shared/agent-session/view/structured-agent-session-draft-hand-off'
import { projectQueuedMessageCards } from '../../../../../shared/agent-session/view/structured-agent-session-queued-cards'
import { queuedMessageIsWaitingAgentMail } from '../../../../../shared/agent-session/view/structured-agent-session-waiting-agent-mail'
import { waitForPromiseWithSignal } from '../../../../../shared/concurrency/abort-signal-reason'
import type { ExecutionHostScope } from '../../../../../shared/execution-host/execution-host'
import {
  isRecoverableRemoteRuntimeConnectionError,
  toRemoteRuntimeClientErrorLike
} from '../../../../../shared/remote-runtime/remote-runtime-client-error-classification'

const QUEUED_PROMPTS_READ_TIMEOUT_MS = 10_000
// Keep recent tail items so a just-admitted prompt stays in page.submissions after its turn opens.
const QUEUED_PROMPTS_HISTORY_TAIL_LIMIT = 20

type QueuedPromptCheck =
  | { kind: 'known'; count: number }
  | { kind: 'unknown' }
  | { kind: 'aborted' }

function countQueuedPromptsForCliFork(
  sessionId: string,
  page: Pick<
    AgentSessionHistoryPage,
    | 'actionablePromptIds'
    | 'nextQueuedMessageId'
    | 'queuedMessages'
    | 'queuePause'
    | 'submissions'
    | 'working'
  >
): number {
  const working = page.working === true
  const rawQueued = page.queuedMessages ?? []
  const queued = rawQueued.filter((message) => !queuedMessageIsWaitingAgentMail(message))
  const cards = projectQueuedMessageCards(queued, page.submissions, {
    agentWorking: working,
    queuePaused: page.queuePause != null,
    steersInTranscript: true
  })
  const recorded = new Set([
    ...rawQueued.map((message) => message.messageId),
    ...handedOffQueuedMessageIds(page.submissions),
    ...page.submissions.map((submission) => submission.clientMessageId)
  ])
  const unsettled = getStructuredAgentSessionPendingSends(sessionId).filter(
    (entry) =>
      entry.phase === 'sending' &&
      entry.uploadState !== 'failed' &&
      !recorded.has(entry.clientMessageId)
  )
  const hasEligibleWaitingCard =
    page.nextQueuedMessageId != null ||
    (page.nextQueuedMessageId === undefined &&
      rawQueued.some(
        (message) =>
          message.state === 'waiting' &&
          !message.paused &&
          (page.queuePause == null || message.queuePaused === false)
      ))
  // On an idle, unblocked chat, the first dispatched send starts a turn rather than queueing.
  const hostWillQueueFirstSend =
    working || hasEligibleWaitingCard || (page.actionablePromptIds?.length ?? 0) > 0
  const directIndex = unsettled.findIndex((entry) => entry.uploadState === undefined)
  const firstDispatchedIndex = hostWillQueueFirstSend ? -1 : Math.max(directIndex, 0)
  const queuedUnsettled = unsettled.filter(
    (entry, index) => index !== firstDispatchedIndex && entry.delivery === 'queue-if-active'
  )
  return cards.length + queuedUnsettled.length
}

function isUnavailableHostError(error: unknown): boolean {
  if (
    error instanceof RuntimeConnectionChangedBeforeSendError ||
    isRuntimeEnvironmentPairingChangedError(error)
  ) {
    return true
  }
  if (
    error instanceof RuntimeRpcCallError &&
    (error.code === 'remote_runtime_unavailable' ||
      error.code === 'runtime_environment_changed' ||
      error.code === 'runtime_manually_disconnected')
  ) {
    return true
  }
  const message = readIpcErrorMessage(error) ?? ''
  if (
    message === 'runtime_manually_disconnected' ||
    message === 'Runtime environment is manually disconnected.' ||
    message.startsWith('Runtime request closed before ') ||
    message.includes('Runtime environment not found')
  ) {
    return true
  }
  const like = toRemoteRuntimeClientErrorLike(error)
  if (
    like.code === 'timeout' ||
    like.code === 'runtime_timeout' ||
    like.message.toLowerCase().includes('timed out')
  ) {
    return false
  }
  return isRecoverableRemoteRuntimeConnectionError(like)
}

async function checkNativeChatCliForkQueuedPrompts(args: {
  sessionId: string
  executionHostScope: ExecutionHostScope
  pairingRevision?: number
  signal?: AbortSignal
}): Promise<QueuedPromptCheck> {
  if (args.signal?.aborted) {
    return { kind: 'aborted' }
  }
  const target = structuredAgentSessionTargetForHost(args.executionHostScope)
  if (!target) {
    return { kind: 'known', count: 0 }
  }
  const deadline = new AbortController()
  const timer = setTimeout(() => deadline.abort(), QUEUED_PROMPTS_READ_TIMEOUT_MS)
  const signal = args.signal ? AbortSignal.any([args.signal, deadline.signal]) : deadline.signal
  try {
    const result = await waitForPromiseWithSignal(
      callRuntimeRpc<AgentSessionHistoryResult>(
        target,
        'agentSession.history',
        {
          sessionId: args.sessionId,
          direction: 'tail',
          limit: QUEUED_PROMPTS_HISTORY_TAIL_LIMIT
        },
        {
          signal,
          timeoutMs: QUEUED_PROMPTS_READ_TIMEOUT_MS,
          abortableLocal: true,
          expectedEnvironmentPairingRevision: args.pairingRevision
        }
      ),
      signal
    )
    if (args.signal?.aborted) {
      return { kind: 'aborted' }
    }
    if (result.page.queuedMessages === undefined) {
      return { kind: 'unknown' }
    }
    return { kind: 'known', count: countQueuedPromptsForCliFork(args.sessionId, result.page) }
  } catch (error) {
    if (args.signal?.aborted) {
      return { kind: 'aborted' }
    }
    if (!deadline.signal.aborted && isUnavailableHostError(error)) {
      throw conversationHostUnavailableError()
    }
    return { kind: 'unknown' }
  } finally {
    clearTimeout(timer)
  }
}

/** Confirm before opening a terminal fork when the source chat still has queued prompts (or queue state couldn't be verified). */
export async function confirmNativeChatCliForkQueuedPrompts(args: {
  sessionId: string
  executionHostScope: ExecutionHostScope
  pairingRevision?: number
  signal?: AbortSignal
  confirmLabel?: string
  confirm: ConfirmationDialogContextValue | null
}): Promise<boolean> {
  if (!args.confirm) {
    return true
  }
  const check = await checkNativeChatCliForkQueuedPrompts(args)
  if (check.kind === 'aborted') {
    return false
  }
  if (check.kind === 'known' && check.count <= 0) {
    return true
  }
  const description =
    check.kind === 'known'
      ? translate(
          'auto.components.tab.bar.nativeChatCliFork.queuedPromptsDescription',
          "This chat has {{count}} queued prompts. Terminal sessions can't carry over Quibo's prompt queue — they stay in the chat and may still run there.",
          {
            count: check.count,
            defaultValue_one:
              "This chat has {{count}} queued prompt. Terminal sessions can't carry over Quibo's prompt queue — it stays in the chat and may still run there."
          }
        )
      : translate(
          'auto.components.tab.bar.nativeChatCliFork.queuedPromptsUnknownDescription',
          "Quibo couldn't check whether this chat has queued prompts. Terminal sessions can't carry over Quibo's prompt queue — any queued prompts stay in the chat and may still run there."
        )
  return args.confirm({
    title: translate(
      'auto.components.tab.bar.nativeChatCliFork.queuedPromptsTitle',
      "Queued prompts won't move to terminal"
    ),
    description,
    confirmLabel:
      args.confirmLabel ??
      translate(
        'components.tab.bar.SortableTabContextMenu.switchToTerminalView',
        'Continue in terminal'
      ),
    cancelLabel: translate('common.cancel', 'Cancel'),
    initialFocus: 'cancel',
    aboveMenus: true,
    signal: args.signal
  })
}
