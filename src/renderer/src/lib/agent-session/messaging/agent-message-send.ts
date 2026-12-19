import type { ActiveAgentNotesSendResult } from './terminal/active-agent-note-send-result'
import type { AgentMessageTarget } from './agent-message-target'
import { sendNotesToActiveAgentSession } from './terminal/active-agent-note-send'
import { relaunchFailedStructuredAgentSessionWithMessage } from '../launch/structured-agent-session-launch-message'
import { getStructuredAgentSessionLaunchLifecycle } from '../launch/structured-agent-session-launch-registry'
import { structuredAgentSessionLaunchHasRetainedInput } from '../launch/structured-agent-session-launch-input'
import {
  type StructuredAgentSessionReservedSend,
  reserveStructuredAgentSessionSend,
  sendStructuredAgentSessionMessage
} from '@/components/native-chat/session/structured/delivery/structured-agent-session-message-sender'
import { updateStructuredAgentSessionPendingSend } from '@/components/native-chat/session/structured/delivery/structured-agent-session-pending-sends'
import { structuredAgentSessionTargetForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { structuredAgentSessionHostSupports } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-support'
import { AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { findBotForChat } from '@/components/bots/bot-workspace'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { workspaceMayHaveAgent } from '../../../../../shared/bots/workspace-agent-resolution'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { readBotHostListed } from '@/lib/bot-catalog-snapshot'
import { readBots, refreshBotHost } from '@/lib/bot-catalog'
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
  /** Recheck the captured browser notes after preparation, ignoring this send's own hold. */
  notesCurrent?: () => boolean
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
  if (args.notesCurrent && !args.notesCurrent()) {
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
  const input = { sessionId: target.sessionId, text: prompt, callerKeepsText: true as const }
  const sent = args.notesCurrent
    ? reserveAnnotation(input, worktreeId, runtime, args.notesCurrent)
    : sendStructuredAgentSessionMessage({ ...input, target: runtime })
  if (!sent) {
    return { status: 'not-ready', code: 'session-send-refused' }
  }
  const outcome = await sent.outcome
  if (args.notesCurrent && outcome === 'dropped') {
    return { status: 'not-ready', code: 'session-send-refused' }
  }
  return outcome === 'recorded'
    ? { status: 'sent' }
    : outcome === 'unconfirmed'
      ? { status: 'unconfirmed', code: 'runtime-unverifiable' }
      : { status: 'not-writable', code: 'session-send-refused' }
}

function reserveAnnotation(
  input: { sessionId: string; text: string; callerKeepsText: true },
  worktreeId: string,
  runtime: RuntimeClientTarget,
  isCurrent: () => boolean
): StructuredAgentSessionReservedSend | null {
  const slot = reserveStructuredAgentSessionSend(input)
  if (!slot) {
    return null
  }
  void annotationQueues(worktreeId, runtime)
    .then((queue) => {
      if (!slot.active()) {
        return
      }
      if (queue === null) {
        slot.release()
        return
      }
      if (queue) {
        updateStructuredAgentSessionPendingSend(input.sessionId, slot.clientMessageId, {
          delivery: 'queue-if-active'
        })
      }
      slot.send(runtime, isCurrent)
    })
    .catch(() => slot.release())
  return slot
}

/** A missing bot is only authoritative after this host has answered bots.list. */
async function annotationQueues(
  worktreeId: string,
  target: RuntimeClientTarget
): Promise<boolean | null> {
  const state = useAppStore.getState()
  const chatQueues = nativeChatQueueFollowUps(state.settings)
  const botQueues = botQueueFollowUps(state.settings)
  let queues = chatQueues
  if (chatQueues !== botQueues && selectBotsEnabled(state) && workspaceMayHaveAgent(worktreeId)) {
    const hostId = getRuntimeTargetHostId(target)
    if (!readBotHostListed(hostId)) {
      await refreshBotHost(hostId)
      if (!readBotHostListed(hostId)) {
        return null
      }
    }
    if (findBotForChat(readBots(), { worktreeId, target })) {
      queues = botQueues
    }
  }
  return (
    queues &&
    structuredAgentSessionHostSupports(target, AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY)
  )
}
