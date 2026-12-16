import type { ActiveAgentNotesSendResult } from './terminal/active-agent-note-send-result'
import type { AgentMessageTarget } from './agent-message-target'
import { sendNotesToActiveAgentSession } from './terminal/active-agent-note-send'
import { relaunchFailedStructuredAgentSessionWithMessage } from '../launch/structured-agent-session-launch-message'
import { getStructuredAgentSessionLaunchLifecycle } from '../launch/structured-agent-session-launch-registry'
import { structuredAgentSessionLaunchHasRetainedInput } from '../launch/structured-agent-session-launch-input'
import { sendStructuredAgentSessionMessage } from '@/components/native-chat/session/structured/delivery/structured-agent-session-message-sender'
import { structuredAgentSessionTargetForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { structuredAgentSessionHostSupports } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-support'
import { AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { findBotForChat } from '@/components/bots/bot-workspace'
import { readBots } from '@/lib/bot-catalog'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import { botQueueFollowUps } from '../../../../../shared/bots/bot-follow-up-behavior'
import { nativeChatQueueFollowUps } from '../../../../../shared/native-chat/input/composer/native-chat-follow-up-behavior'
import { useAppStore } from '@/store/index'

export async function sendMessageToAgent(args: {
  worktreeId: string
  target: AgentMessageTarget
  prompt: string
  /** False leaves the prompt unsent in a terminal agent's input; a chat takes it in its composer instead. */
  submit?: boolean
  queueLikeChat?: boolean
}): Promise<ActiveAgentNotesSendResult> {
  const { target, worktreeId, submit = true } = args
  const prompt = args.prompt.trim()
  if (!prompt) {
    return { status: 'empty', code: 'empty' }
  }
  if (target.kind === 'terminal') {
    return sendNotesToActiveAgentSession({
      worktreeId,
      prompt,
      noteTarget: { tabId: target.tabId, leafId: target.leafId },
      ...(submit ? {} : { submit: false })
    })
  }
  // A chat's unsent text belongs in its composer; this path only sends to it.
  if (!submit) {
    return { status: 'not-writable', code: 'session-send-refused' }
  }
  const state = useAppStore.getState()
  const tab = (state.unifiedTabsByWorktree[worktreeId] ?? []).find(
    (candidate) =>
      candidate.contentType === 'agent-session' && candidate.entityId === target.sessionId
  )
  const runtime = tab ? structuredAgentSessionTargetForTab(state, tab) : null
  if (!runtime) {
    return { status: 'not-writable', code: 'session-send-refused' }
  }
  const lifecycle = getStructuredAgentSessionLaunchLifecycle(worktreeId, target.sessionId)
  // A chat still starting takes no send yet: the notes wait, as its composer would.
  if (
    lifecycle === 'pending' ||
    (lifecycle === 'visibility-unknown' &&
      !structuredAgentSessionLaunchHasRetainedInput(worktreeId, target.sessionId))
  ) {
    return { status: 'not-ready', code: 'session-send-refused' }
  }
  const relaunched = relaunchFailedStructuredAgentSessionWithMessage(
    worktreeId,
    target.sessionId,
    prompt,
    { callerKeepsText: true }
  )
  if (relaunched) {
    const result = await relaunched
    return result.delivered
      ? { status: 'sent' }
      : result.unconfirmed
        ? { status: 'unconfirmed', code: 'runtime-unverifiable' }
        : { status: 'not-writable', code: 'session-send-refused' }
  }
  const isBotChat =
    args.queueLikeChat &&
    selectBotsEnabled(state) &&
    findBotForChat(readBots(), { worktreeId, target: runtime }) !== null
  const queueIfActive =
    args.queueLikeChat &&
    (isBotChat ? botQueueFollowUps(state.settings) : nativeChatQueueFollowUps(state.settings)) &&
    (await structuredAgentSessionHostSupports(
      runtime,
      AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY
    ))
  const sent = sendStructuredAgentSessionMessage({
    sessionId: target.sessionId,
    target: runtime,
    text: prompt,
    ...(queueIfActive ? { delivery: 'queue-if-active' as const } : {}),
    callerKeepsText: true
  })
  // The chat's own send is still out: the notes wait, as its composer would.
  if (!sent) {
    return { status: 'not-ready', code: 'session-send-refused' }
  }
  const outcome = await sent.outcome
  return outcome === 'recorded'
    ? { status: 'sent' }
    : outcome === 'unconfirmed'
      ? { status: 'unconfirmed', code: 'runtime-unverifiable' }
      : { status: 'not-writable', code: 'session-send-refused' }
}
