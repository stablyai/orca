import { structuredAgentSessionPayloadFingerprint } from '../../../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import type { NativeChatComposerSendIntent } from './native-chat-composer-send-intent'
import type { NativeChatComposerImageAttachment } from '../../attachments/chips/native-chat-image-attachment'
import type { NativeChatStructuredComposerTransport } from './native-chat-structured-composer-transport'
import { nativeChatComposerDraftStorage } from '../../drafts/native-chat-composer-draft-storage'
import { threadDraftBusy } from '../../drafts/switch-thread-workspace'
import { claimThreadSend, settleThreadSend, withThreadSend } from '../../drafts/thread-first-send'
import {
  agentSessionSendBodyFingerprint,
  structuredAgentSessionSendBody
} from '../../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  nativeChatStructuredPrompt,
  dispatchNativeChatStructuredComposerText as dispatch
} from './native-chat-structured-composer-dispatch'
import { translate } from '@/i18n/i18n'
import type { StructuredAgentSessionSendOutcome } from '../../session/structured/delivery/structured-agent-session-send-runtime'

export type NativeChatStructuredComposerSend = (
  text: string,
  attachments?: readonly NativeChatComposerImageAttachment[],
  intent?: NativeChatComposerSendIntent
) => Promise<boolean>

type ThreadDispatch = Awaited<ReturnType<typeof dispatch>> & { keepDraft?: boolean }

// 保持提交快照和附件的所有权，直到宿主确认实际交付的内容。
export async function dispatchThreadText(
  scope: string,
  command: boolean,
  ...args: Parameters<typeof dispatch>
): Promise<ThreadDispatch> {
  const thread = nativeChatComposerDraftStorage().thread
  const refusal = () => ({
    accepted: false,
    error: translate('threads.checkInput', 'Delivery could not be confirmed. Your draft was kept.'),
    revealsTranscript: false
  })
  if (threadDraftBusy(scope)) {
    return refusal()
  }
  return withThreadSend<ThreadDispatch>(
    scope,
    args[0].runtime === 'local',
    () => dispatch(...args),
    async (_sessionId, submission) => {
      if (command) {
        const [transport, text, attachments, skills, intent, onPending] = args
        return dispatch(
          transport,
          text,
          attachments,
          skills,
          { ...intent, commandOnly: true },
          onPending
        )
      }
      if (!thread) {
        return refusal()
      }
      const [transport, text, attachments = [], skills, intent] = args
      const body = structuredAgentSessionSendBody(
        nativeChatStructuredPrompt(text, attachments),
        attachments.map(({ path }) => ({ path, previewUri: '' })),
        skills
      )
      const claim = await claimThreadSend(
        scope,
        agentSessionSendBodyFingerprint(transport.sessionId, body),
        submission
      )
      if (!claim) {
        return refusal()
      }
      const { resolve, promise } = Promise.withResolvers<StructuredAgentSessionSendOutcome>()
      let created = false
      const result = await dispatch(transport, text, attachments, skills, {
        ...intent,
        reservedMessageId: claim.clientMessageId,
        callerKeepsText: true,
        onCreated: (id) => {
          created = id === claim.clientMessageId
        },
        onSettled: resolve
      })
      if (!created) {
        await settleThreadSend(claim, 'not-created')
        return result.accepted ? refusal() : result
      }
      if (!result.accepted) {
        return result
      }
      const outcome = await promise
      // 入队回执不代表投递。挂起时由单一观察者接续，用户可继续编辑。
      const settled = await settleThreadSend(claim, 'caller')
      if (!settled || !settled.delivered) {
        return refusal()
      }
      intent?.onSettled?.(outcome)
      return { ...result, keepDraft: !settled.clear }
    },
    refusal
  )
}

export { threadDraftBusy }
// Goal 申请与消息相同的排他锁。被宿主拒绝时仍由输入框保留目标文本。
export async function sendThreadGoal(
  scope: string,
  goal: NonNullable<NativeChatStructuredComposerTransport['threadGoal']>,
  objective: string,
  local: boolean
) {
  if (threadDraftBusy(scope)) {
    return
  }
  return withThreadSend(
    scope,
    local,
    async () => {
      const outcome = await goal.setObjective(objective)
      return { outcome, clear: outcome === 'accepted' }
    },
    async (sessionId, submission) => {
      const fingerprint = structuredAgentSessionPayloadFingerprint({
        method: 'agentSession.threadGoal',
        sessionId,
        fields: { change: { kind: 'set', objective } }
      })
      const claim = await claimThreadSend(scope, `goal:${fingerprint}`, submission)
      if (!claim) {
        return
      }
      const outcome = await goal.setObjective(objective, claim.clientMessageId)
      const settled = await settleThreadSend(claim, 'caller')
      return outcome === 'accepted' && (!settled || !settled.delivered)
        ? undefined
        : { outcome, clear: !!settled && settled.clear }
    },
    () => undefined
  ).catch(() => undefined)
}
