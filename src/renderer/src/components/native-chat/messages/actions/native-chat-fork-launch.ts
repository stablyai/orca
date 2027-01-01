import { agentSessionForkSourceFailureWords } from '#shared/agent-session/failures/agent-session-fork-source-failure-words'
import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import { sayAgentSessionFailureTranslated } from '@/lib/agent-session/failure-text/agent-session-failure-words-text'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'

import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import {
  cancelStructuredAgentLaunch,
  startStructuredAgentLaunch
} from '@/lib/agent-session/launch/structured-agent-session-launch'
import { StructuredAgentSessionLaunchCancelledError } from '@/lib/agent-session/launch/structured-agent-session-launch-recovery'
import { captureStructuredLaunchSurfaceAddress } from '@/lib/agent-session/launch/structured-agent-session-launch-surface'
import type { StructuredLaunchSurfaceAddress } from '@/lib/agent-session/launch/structured-agent-session-launch-record'
import { STRUCTURED_LAUNCH_FORK_UNSUPPORTED_REFUSAL } from '@/lib/agent-session/launch/structured-agent-session-launch-fork-support'
import { structuredLaunchFailure } from '@/lib/agent-session/launch/structured-agent-session-launch-failure'
import type { StructuredPromptDeliveryResult } from '@/lib/agent-session/launch/structured-agent-session-launch-callers'
import { hostPermissionRefusedText } from '@/lib/agent-session/launch/structured-agent-session-launch-permission-notice'
import { noticeNativeChatForkSourceRuns } from '@/components/native-chat/messages/actions/native-chat-fork-source-runs-notice'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import {
  StructuredAgentSessionCreateAbandonedError,
  StructuredAgentSessionCreateRefusalError
} from '@/lib/agent-session/launch/structured-agent-session-launch-errors'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import type { StructuredAgentSessionForkSource } from '../../../../../../shared/agent-session/lifecycle/operations/structured-agent-session-create'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

type NativeChatForkRequest = {
  agent: TuiAgent
  worktreeId: string
  target: RuntimeClientTarget
  forkFrom: StructuredAgentSessionForkSource
  /** Client-only admission requirement; reacquired from the child after reload. */
  forkRequiresInheritedOriginal?: boolean
  surfaceAddress: StructuredLaunchSurfaceAddress
}

/** Right after the source chat's tab, in that tab's group; read at the click, before the tab can move. */
export function nativeChatForkSurfaceAddress(
  worktreeId: string,
  sourceTabId: string
): StructuredLaunchSurfaceAddress {
  const group = useAppStore
    .getState()
    .groupsByWorktree[worktreeId]?.find((entry) => entry.tabOrder.includes(sourceTabId))
  if (!group) {
    return captureStructuredLaunchSurfaceAddress(worktreeId)
  }
  return {
    worktreeId,
    targetGroupId: group.id,
    precedingTabIds: group.tabOrder.slice(0, group.tabOrder.indexOf(sourceTabId) + 1)
  }
}

function executionHostIdFor(target: RuntimeClientTarget): ExecutionHostId {
  return target.kind === 'local'
    ? LOCAL_EXECUTION_HOST_ID
    : toRuntimeExecutionHostId(target.environmentId)
}

/** A side chat (`/btw`) opens beside its source; its question, if any, is the fork's first message. */
export type NativeChatSideChatRequest = { question?: string }

/** Whether a side question reached the fork; `unconfirmed` may have. */
type NativeChatSideQuestionDelivery = 'sent' | 'failed' | 'unconfirmed'

/** The chat a fork opened (or may have opened), and, for a side question, whether it went out. */
export type NativeChatForkOutcome = {
  chat?: { sessionId: string; executionHostId: ExecutionHostId }
  question?: NativeChatSideQuestionDelivery
  cancelled?: true
}

export type ActiveNativeChatForkHandle = {
  sessionId: string
  cancel: () => Promise<void>
}

/** Reads the source transcript size asynchronously for the fork dialog; null on older hosts or errors. */
export async function readNativeChatForkSourceSize(
  target: RuntimeClientTarget,
  sessionId: string,
  signal?: AbortSignal
): Promise<number | null> {
  try {
    const result = await callStructuredAgentSession(
      target,
      'agentSession.forkSourceSize',
      { sessionId },
      signal ? { signal, abortableLocal: true } : undefined
    )
    return result.byteSize
  } catch (error) {
    if (isMethodMissing(error, HOSTS_BEFORE.v1_4_331)) {
      return null
    }
    return null
  }
}

/** Cancels both the renderer launch state and the executing host's in-flight conversation copy. */
export async function cancelNativeChatFork(
  target: RuntimeClientTarget,
  worktreeId: string,
  sessionId: string
): Promise<void> {
  cancelStructuredAgentLaunch(worktreeId, sessionId)
  try {
    await callStructuredAgentSession(target, 'agentSession.cancelFork', { sessionId })
  } catch (error) {
    if (!isMethodMissing(error, HOSTS_BEFORE.v1_4_331)) {
      console.warn('[native-chat-fork] cancelling in-flight fork copy failed', error)
    }
  }
}

function isForkCancelledFailure(error: unknown): boolean {
  return (
    error instanceof StructuredAgentSessionLaunchCancelledError ||
    (error instanceof StructuredAgentSessionCreateRefusalError &&
      error.refusal?.details?.reason === 'forkCancelled')
  )
}

/** Opens the fork in a new chat tab and says, once, why it didn't; the source chat is never touched.
 *  A side question stays the caller's until it goes out, so no composer gets a copy. */
export async function launchNativeChatFork(
  request: NativeChatForkRequest & {
    side?: NativeChatSideChatRequest
    onStarted?: (handle: ActiveNativeChatForkHandle) => void
  }
): Promise<NativeChatForkOutcome> {
  const question = request.side?.question
  let userCancelled = false
  let launch: ReturnType<typeof startStructuredAgentLaunch>
  try {
    launch = startStructuredAgentLaunch(request.worktreeId, request.agent, {
      requestId: createNonSecureContextUuid(),
      executionHostId: executionHostIdFor(request.target),
      forkFrom: request.forkFrom,
      forkRequiresInheritedOriginal: request.forkRequiresInheritedOriginal,
      // A side chat is selected once it sits beside its source.
      activate: request.side === undefined,
      surfaceAddress: request.surfaceAddress,
      ...(question ? { prompt: question, promptKeptByCaller: true as const } : {})
    })
  } catch (error) {
    reportNativeChatForkFailure(request.agent, error, false)
    return question ? { question: 'failed' } : {}
  }
  request.onStarted?.({
    sessionId: launch.sessionId,
    cancel: () => {
      userCancelled = true
      return cancelNativeChatFork(request.target, request.worktreeId, launch.sessionId)
    }
  })
  const failure = await launch.launchResult.then(
    () => null,
    (error: unknown) => ({ error })
  )
  if (userCancelled || (failure && isForkCancelledFailure(failure.error))) {
    if (userCancelled) {
      toast.message(translate('components.native-chat.fork.cancelled', 'Fork cancelled'))
    }
    return { cancelled: true }
  }
  // A question sent after create can still be refused once the chat exists.
  const delivery = launch.promptDeliveryResult
    ? await sideQuestionDelivery(launch.promptDeliveryResult)
    : undefined
  const chat = forkChat(launch)
  if (delivery === 'unconfirmed') {
    reportSideQuestion(request.agent, delivery)
    return { chat, question: delivery }
  }
  if (failure && !(failure.error instanceof StructuredAgentSessionCreateAbandonedError)) {
    const unconfirmed = launch.isVisibilityUnknown()
    reportNativeChatForkFailure(request.agent, failure.error, unconfirmed)
    return { ...(unconfirmed ? { chat } : {}), ...(delivery ? { question: delivery } : {}) }
  }
  // The fork may have said so too, but it stays in the background.
  if (delivery === 'failed') {
    reportSideQuestion(request.agent, delivery)
  }
  if (!failure && !request.side) {
    void noticeNativeChatForkSourceRuns(request.target, request.forkFrom.sessionId)
  }
  return { ...(failure ? {} : { chat }), ...(delivery ? { question: delivery } : {}) }
}

function forkChat(launch: ReturnType<typeof startStructuredAgentLaunch>) {
  return { sessionId: launch.sessionId, executionHostId: launch.executionHostId }
}

function sideQuestionDelivery(
  result: Promise<StructuredPromptDeliveryResult>
): Promise<NativeChatSideQuestionDelivery> {
  return result.then(
    (outcome) =>
      outcome.delivered || outcome.inComposer || outcome.recipientOwned
        ? 'sent'
        : outcome.unconfirmed
          ? 'unconfirmed'
          : 'failed',
    () => 'failed'
  )
}

/** The source keeps the question either way; the fork it may be in waits in the background. */
function reportSideQuestion(agent: TuiAgent, delivery: 'failed' | 'unconfirmed'): void {
  const values = { agent: structuredAgentLabel(agent) }
  if (delivery === 'unconfirmed') {
    toast.error(
      translate(
        'components.native-chat.sideChat.questionUnconfirmed',
        "{{agent}} couldn't confirm the side chat got your question",
        values
      ),
      {
        description: translate(
          'components.native-chat.sideChat.questionUnconfirmedDetail',
          'Check the side chat before asking again. Your question is still in this chat.'
        )
      }
    )
    return
  }
  toast.error(
    translate(
      'components.native-chat.sideChat.questionNotSent',
      "{{agent}} didn't get your question",
      values
    ),
    {
      description: translate(
        'components.native-chat.sideChat.questionNotSentDetail',
        'Your question is still in this chat. Send /btw again to retry.'
      )
    }
  )
}

function reportNativeChatForkFailure(agent: TuiAgent, error: unknown, unconfirmed: boolean): void {
  const agentLabel = structuredAgentLabel(agent)
  if (unconfirmed) {
    toast.error(
      translate('components.native-chat.fork.unconfirmed', "{{agent}} couldn't confirm the fork", {
        agent: agentLabel
      }),
      {
        description: translate(
          'components.native-chat.fork.unconfirmedDetail',
          'It may have opened anyway. Check Session History before forking again.'
        )
      }
    )
    return
  }
  toast.error(
    translate('components.native-chat.fork.failed', "{{agent}} couldn't fork this chat", {
      agent: agentLabel
    }),
    { description: forkFailureDetail(agentLabel, error) }
  )
}

function forkFailureDetail(agentLabel: string, error: unknown): string {
  const code = error instanceof StructuredAgentSessionCreateRefusalError ? error.code : undefined
  if (code === STRUCTURED_LAUNCH_FORK_UNSUPPORTED_REFUSAL) {
    return translate(
      'components.native-chat.fork.hostUnsupported',
      'This host runs an older Orca. Update Orca on the host, then try again.'
    )
  }
  if (code === 'structured_agent_session_host_permission') {
    return hostPermissionRefusedText(agentLabel, 'refused')
  }
  const sourceFailure =
    error instanceof StructuredAgentSessionCreateRefusalError
      ? agentSessionForkSourceFailureWords(
          error.message,
          agentLabel,
          sayAgentSessionFailureTranslated
        )
      : null
  if (sourceFailure) {
    return sourceFailure
  }
  const causeText = structuredLaunchFailure(error)?.causeText
  if (causeText) {
    return causeText
  }
  // The host words its own fork refusals ("hasn't finished this response yet").
  if (code !== undefined && error instanceof Error && error.message && error.message !== code) {
    return error.message
  }
  return translate('components.native-chat.fork.failedDetail', 'Your chat is unchanged. Try again.')
}
