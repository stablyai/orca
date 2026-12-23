import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { sendStructuredAgentSessionMessage } from '@/components/native-chat/session/structured/delivery/structured-agent-session-message-sender'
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
  settledStructuredSendResult
} from './structured-note-send-preparation'
import { sendNotesToActiveAgentSession } from './terminal/active-agent-note-send'
import type { ActiveAgentNotesSendResult } from './terminal/active-agent-note-send-result'

export { prepareStructuredNoteImages, type StructuredNoteImageUploadDeps }

export async function sendMessageToAgent(
  args: {
    worktreeId: string
    target: AgentMessageTarget
    prompt: string
    /** Optional image paths (e.g. browser annotation screenshots) to attach to structured/bot chats. */
    imagePaths?: readonly string[]
    /** Execution host where `imagePaths` live; defaults to local. */
    sourceHostId?: ExecutionHostId
    /** False leaves the prompt unsent in a terminal agent's input; a chat takes it in its composer instead. */
    submit?: boolean
  },
  deps: StructuredNoteImageUploadDeps = {}
): Promise<ActiveAgentNotesSendResult> {
  const { target, worktreeId, submit = true, imagePaths } = args
  const prompt = args.prompt.trim()
  if (!prompt) {
    return { status: 'empty', code: 'empty' }
  }
  if (target.kind === 'terminal') {
    return sendNotesToActiveAgentSession({
      worktreeId: target.worktreeId ?? worktreeId,
      prompt,
      noteTarget: { tabId: target.tabId, leafId: target.leafId },
      ...(submit ? {} : { submit: false })
    })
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
      { worktreeId, prompt, imagePaths, sourceHostId, sessionId, runtime },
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
      { worktreeId, prompt, imagePaths, sourceHostId, sessionId: target.sessionId, runtime },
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

  let sendRuntime = runtime
  let delivery = target.delivery
  if (resolved) {
    const deliveryOrPromise = resolveStructuredMessageDelivery(
      targetWorktreeId,
      target.sessionId,
      resolved.tab,
      runtime
    )
    const decision =
      deliveryOrPromise instanceof Promise ? await deliveryOrPromise : deliveryOrPromise
    if (decision.kind === 'not-writable') {
      return { status: 'not-writable', code: 'session-send-refused' }
    }
    if (decision.kind === 'not-ready') {
      return { status: 'not-ready', code: 'session-send-refused' }
    }
    sendRuntime = decision.runtime
    delivery = target.delivery ?? decision.delivery
  }

  const prep = createStructuredSendPreparation(
    {
      worktreeId,
      prompt,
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
