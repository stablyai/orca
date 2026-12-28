import { useAppStore } from '@/store/index'
import {
  appendPendingSendCache,
  nextNativeChatPendingSendId
} from '@/store/native-chat/pending-sends/native-chat-pending-send-cache'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import {
  reserveStructuredAgentSessionSend,
  sendStructuredAgentSessionMessage
} from '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-message-sender'
import { structuredAgentSessionSendsHeld } from '@/lib/agent-session/messaging/structured-agent-session-pending-sends'
import type { StructuredAgentSessionSent } from '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-send-runtime'
import { openBotChat } from '@/lib/bot-catalog'
import { botHostTarget } from '@/lib/bot-hosts'
import { relaunchFailedStructuredAgentSessionWithMessage } from '../launch/structured-agent-session-launch-message'
import { getStructuredAgentSessionLaunchLifecycle } from '../launch/structured-agent-session-launch-registry'
import type { AgentMessageTarget } from './agent-message-target'
import {
  isStructuredSessionStarting,
  resolveStructuredMessageDelivery,
  resolveStructuredSessionTab
} from './structured-message-delivery'
import {
  prepareStructuredNoteImages,
  type StructuredNoteImageUploadDeps
} from './structured-note-image-upload'
import {
  createStructuredSendPreparation,
  settledStructuredSendResult,
  type StructuredSendPreparation
} from './structured-note-send-preparation'
import { sendNotesToActiveAgentSession } from './terminal/active-agent-note-send'
import type { ActiveAgentNotesSendResult } from './terminal/active-agent-note-send-result'

export { prepareStructuredNoteImages, type StructuredNoteImageUploadDeps }

export async function sendMessageToAgent(
  args: {
    worktreeId: string
    target: AgentMessageTarget
    prompt: string
    /** `prompt` without generated workspace context, so a screenshot retry still matches when that changes. */
    noteContent?: string
    /** Optional image paths (e.g. browser annotation screenshots) to attach to structured/bot chats. */
    imagePaths?: readonly string[]
    /** Execution host where `imagePaths` live; defaults to local. */
    sourceHostId?: ExecutionHostId
    /** False leaves the prompt unsent in a terminal agent's input; a chat takes it in its composer instead. */
    submit?: boolean
  },
  deps: StructuredNoteImageUploadDeps = {}
): Promise<ActiveAgentNotesSendResult> {
  const { target, worktreeId, submit = true, imagePaths, noteContent } = args
  const prompt = args.prompt.trim()
  if (!prompt) {
    return { status: 'empty', code: 'empty' }
  }
  if (target.kind === 'terminal') {
    const paneKey = makePaneKey(target.tabId, target.leafId)
    // Read before the send, which can end this turn.
    const running = useAppStore.getState().agentStatusByPaneKey.get(paneKey)
    const sentAt = Date.now()
    const result = await sendNotesToActiveAgentSession({
      worktreeId: target.worktreeId ?? worktreeId,
      prompt,
      noteTarget: { tabId: target.tabId, leafId: target.leafId },
      ...(submit ? {} : { submit: false })
    })
    // The transcript has no row until the agent takes it, so its chat would show nothing.
    if (
      submit &&
      result.status === 'sent' &&
      running?.state === 'working' &&
      running.agentType &&
      running.turnStartedAt !== undefined
    ) {
      appendPendingSendCache(
        { paneKey, agent: running.agentType },
        {
          id: nextNativeChatPendingSendId(sentAt),
          text: prompt,
          sentAt,
          queuedDuringWorkingEpoch: running.turnStartedAt,
          outsideChat: true
        }
      )
    }
    return result
  }
  // A chat's unsent text belongs in its composer; this path only sends to it.
  if (!submit) {
    return { status: 'not-writable', code: 'session-send-refused' }
  }
  const sourceHostId = args.sourceHostId ?? LOCAL_EXECUTION_HOST_ID

  if (target.kind === 'bot-chat') {
    let runtime: RuntimeClientTarget
    try {
      runtime = botHostTarget(target.hostId)
    } catch {
      return { status: 'not-writable', code: 'session-send-refused' }
    }
    let sessionId = target.sessionId?.trim() || ''
    if (!sessionId) {
      try {
        sessionId = await openBotChat({ id: target.botId, hostId: target.hostId })
      } catch {
        return { status: 'not-writable', code: 'session-send-refused' }
      }
    }
    if (!sessionId) {
      return { status: 'not-writable', code: 'session-send-refused' }
    }
    const prep = createStructuredSendPreparation(
      { worktreeId, prompt, noteContent, imagePaths, sourceHostId, sessionId, runtime },
      deps
    )
    if (!prep.ok) {
      return prep.result
    }
    const sent = sendStructuredAgentSessionMessage({
      sessionId,
      target: runtime,
      text: prep.initialText,
      ...(prep.attachments.length > 0 ? { attachments: prep.attachments } : {}),
      ...(prep.prepareAttachments ? { prepareAttachments: prep.prepareAttachments } : {}),
      delivery: 'queue-if-active',
      callerKeepsText: true
    })
    if (!sent) {
      return { status: 'not-ready', code: 'session-send-refused' }
    }
    const outcome = await sent.outcome
    return settledStructuredSendResult(
      outcome === 'recorded' ? 'recorded' : outcome === 'unconfirmed' ? 'unconfirmed' : 'other',
      prep
    )
  }

  const targetWorktreeId = target.worktreeId ?? worktreeId
  const resolved = resolveStructuredSessionTab(targetWorktreeId, target.sessionId)
  const runtime = target.runtimeTarget ?? resolved?.runtime ?? null
  if (!runtime) {
    return { status: 'not-writable', code: 'session-send-refused' }
  }
  // A chat still starting takes no send yet: the notes wait, as its composer would.
  if (isStructuredSessionStarting(targetWorktreeId, target.sessionId)) {
    return { status: 'not-ready', code: 'session-send-refused' }
  }
  if (getStructuredAgentSessionLaunchLifecycle(targetWorktreeId, target.sessionId) === 'failed') {
    const relaunchPrep = createStructuredSendPreparation(
      {
        worktreeId,
        prompt,
        noteContent,
        imagePaths,
        sourceHostId,
        sessionId: target.sessionId,
        runtime
      },
      deps
    )
    if (!relaunchPrep.ok) {
      return relaunchPrep.result
    }
    const relaunched = relaunchFailedStructuredAgentSessionWithMessage(
      targetWorktreeId,
      target.sessionId,
      relaunchPrep.initialText,
      {
        callerKeepsText: true,
        ...(relaunchPrep.attachments.length > 0 ? { attachments: relaunchPrep.attachments } : {}),
        ...(relaunchPrep.prepareForRelaunch ? { prepare: relaunchPrep.prepareForRelaunch } : {})
      }
    )
    if (relaunched) {
      const result = await relaunched
      return settledStructuredSendResult(
        result.delivered ? 'recorded' : result.unconfirmed ? 'unconfirmed' : 'other',
        relaunchPrep
      )
    }
  }
  if (structuredAgentSessionSendsHeld(target.sessionId)) {
    return { status: 'not-ready', code: 'session-send-refused' }
  }
  const deliveryOrPromise = resolved
    ? resolveStructuredMessageDelivery(targetWorktreeId, target.sessionId, resolved.tab, runtime)
    : ({ kind: 'ready', runtime, delivery: target.delivery } as const)

  if (!(deliveryOrPromise instanceof Promise)) {
    if (deliveryOrPromise.kind === 'not-writable') {
      return { status: 'not-writable', code: 'session-send-refused' }
    }
    if (deliveryOrPromise.kind === 'not-ready') {
      return { status: 'not-ready', code: 'session-send-refused' }
    }
    const sendRuntime = deliveryOrPromise.runtime
    const delivery = target.delivery ?? deliveryOrPromise.delivery
    const prep = createStructuredSendPreparation(
      {
        worktreeId,
        prompt,
        noteContent,
        imagePaths,
        sourceHostId,
        sessionId: target.sessionId,
        runtime: sendRuntime
      },
      deps
    )
    if (!prep.ok) {
      return prep.result
    }
    const sent = sendStructuredAgentSessionMessage({
      sessionId: target.sessionId,
      target: sendRuntime,
      text: prep.initialText,
      ...(prep.attachments.length > 0 ? { attachments: prep.attachments } : {}),
      ...(prep.prepareAttachments ? { prepareAttachments: prep.prepareAttachments } : {}),
      ...(delivery ? { delivery } : {}),
      callerKeepsText: true
    })
    // The chat's own send is still out: the notes wait, as its composer would.
    if (!sent) {
      return { status: 'not-ready', code: 'session-send-refused' }
    }
    const outcome = await sent.outcome
    return settledStructuredSendResult(
      outcome === 'recorded' ? 'recorded' : outcome === 'unconfirmed' ? 'unconfirmed' : 'other',
      prep
    )
  }

  // Claim a FIFO send slot before awaiting bot-list or capability lookups so later composer sends cannot overtake notes.
  const reservation = reserveStructuredAgentSessionSend({
    sessionId: target.sessionId,
    text: prompt,
    callerKeepsText: true
  })
  if (!reservation) {
    void deliveryOrPromise.catch(() => {})
    return { status: 'not-ready', code: 'session-send-refused' }
  }
  let sent: StructuredAgentSessionSent | null = null
  let prep: Extract<StructuredSendPreparation, { ok: true }> | null = null
  try {
    const decision = await Promise.race([
      deliveryOrPromise.catch(() => ({ kind: 'not-writable' as const })),
      reservation.outcome.then(() => null)
    ])
    if (!decision || decision.kind === 'not-writable') {
      return { status: 'not-writable', code: 'session-send-refused' }
    }
    if (decision.kind === 'not-ready') {
      return { status: 'not-ready', code: 'session-send-refused' }
    }
    const preparedSend = createStructuredSendPreparation(
      {
        worktreeId,
        prompt,
        noteContent,
        imagePaths,
        sourceHostId,
        sessionId: target.sessionId,
        runtime: decision.runtime
      },
      deps
    )
    if (!preparedSend.ok) {
      return preparedSend.result
    }
    prep = preparedSend
    if (prep.prepareForRelaunch) {
      reservation.legacy()
      const uploadAbort = new AbortController()
      void reservation.outcome.then(() => uploadAbort.abort())
      try {
        const prepared = await prep.prepareForRelaunch(target.sessionId, decision.runtime, {
          signal: uploadAbort.signal
        })
        if (!reservation.active()) {
          return { status: 'not-writable', code: 'session-send-refused' }
        }
        reservation.prepare({ text: prepared.text, attachments: prepared.attachments })
      } catch {
        return prep.earlyRefusal() ?? { status: 'not-writable', code: 'session-send-refused' }
      }
    } else if (prep.initialText !== prompt || prep.attachments.length > 0) {
      reservation.prepare({ text: prep.initialText, attachments: prep.attachments })
    }
    const delivery = target.delivery ?? decision.delivery
    sent = reservation.send(decision.runtime, delivery ? { delivery } : undefined)
  } finally {
    if (!sent) {
      reservation.release()
    }
  }
  if (!sent || !prep) {
    return { status: 'not-writable', code: 'session-send-refused' }
  }
  const outcome = await sent.outcome
  return settledStructuredSendResult(
    outcome === 'recorded' ? 'recorded' : outcome === 'unconfirmed' ? 'unconfirmed' : 'other',
    prep
  )
}
