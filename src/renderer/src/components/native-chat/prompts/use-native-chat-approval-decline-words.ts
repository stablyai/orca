import { useEffect, useMemo, useRef } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { canonicalJson } from '#shared/json/canonical-json'
import { fingerprintString } from '#shared/text/string-fingerprint'
import { approvalDeclineOptionId } from '../../../../../shared/agent-session/requests/prompts/agent-session-approval-decline'
import { nativeChatAnswerSendIntent } from '../../../../../shared/native-chat/input/composer/native-chat-follow-up-behavior'
import { isPlanApprovalSubject } from '../../../../../shared/agent-session/requests/prompts/agent-session-approval-subject'
import type { StructuredPromptItem } from '../../../../../shared/agent-session/view/structured-agent-session-message-projection'
import { useNativeChatViewState } from '../pane/ownership/native-chat-view-memory'
import { appendNativeChatDraftCache } from '@/store/native-chat/drafts/native-chat-draft-views'
import { structuredAgentSessionDraftScopeKey } from '@/store/native-chat/drafts/native-chat-draft-scope'
import type { NativeChatStructuredComposerTransport } from '../composer/submit/native-chat-structured-composer-transport'
import { useNativeChatApprovalWords } from './native-chat-question-answer-draft'
import type { useStructuredPromptResponseHold } from './use-structured-prompt-response-hold'

/** Where the open approval's words go: the chat's agent, its session and its send. */
export type NativeChatApprovalDeclineReply = Pick<
  NativeChatStructuredComposerTransport,
  'send' | 'sessionId' | 'sendFollowUp' | 'steerInterrupts'
> & { agentLabel: string }

/** Words typed on an approval card, sent with its decline (`optionId`) to the agent that asked. */
export type NativeChatApprovalDeclineWords = {
  optionId: string
  value: string
  disabled: boolean
  onChange: (value: string) => void
  onSend: () => void
  sendLabel: string
  placeholder: string
}

/** The words typed on the chat's open approval, kept with the tab for one request at a time and saved
 *  for a reload. They go with the decline where its agent takes them, otherwise as the next message. */
export function useNativeChatApprovalDeclineWords(
  prompt: StructuredPromptItem | null,
  { respond, holds }: ReturnType<typeof useStructuredPromptResponseHold>,
  reply: NativeChatApprovalDeclineReply | undefined
): NativeChatApprovalDeclineWords | undefined {
  const t = useTranslate()
  const open = useRef(true)
  useEffect(() => {
    open.current = true
    return () => {
      open.current = false
    }
  }, [])
  const body = prompt?.body.kind === 'approval' ? prompt.body : null
  const asked = useMemo(() => body && fingerprintString(canonicalJson(body)), [body])
  const [kept, setKept] = useNativeChatViewState<{ itemId: string; text: string } | null>(
    'decline-words',
    null
  )
  const saved = useNativeChatApprovalWords(
    prompt && reply && asked
      ? { sessionId: reply.sessionId, promptKey: `${prompt.itemId}:${prompt.revision}`, asked }
      : null
  )
  const optionId = body && reply ? approvalDeclineOptionId(body) : null
  if (!prompt || !body || !reply || optionId === null) {
    return undefined
  }
  const { itemId } = prompt
  // The tab's copy first: a question open in the same chat can replace the saved one.
  const value = kept?.itemId === itemId ? kept.text : saved.words
  const setWords = (text: string): void => {
    saved.setWords(text)
    setKept(text ? { itemId, text } : null)
  }
  const returnWords = (text: string): void => {
    saved.returnWords(text)
    setKept((current) => current ?? { itemId, text })
  }
  const plan = isPlanApprovalSubject(body.subject)
  const agent = { agent: reply.agentLabel }
  return {
    optionId,
    value,
    disabled: holds(prompt),
    onChange: setWords,
    sendLabel: plan
      ? t('components.native-chat.approval.sendAndKeepPlanning', 'Send and keep planning')
      : t('components.native-chat.approval.denyAndSend', 'Deny and send'),
    placeholder: plan
      ? t(
          'components.native-chat.approval.declineWordsPlan',
          'Or tell {{agent}} what to change…',
          agent
        )
      : t(
          'components.native-chat.approval.declineWords',
          'Or tell {{agent}} what to do instead…',
          agent
        ),
    onSend: () => {
      const text = value.trim()
      // Cleared first: the request can leave the list before its answer returns.
      setWords('')
      const toComposer = (): void =>
        void appendNativeChatDraftCache(structuredAgentSessionDraftScopeKey(reply.sessionId), value)
      // Refused or unconfirmed: the words return to the card, or to the composer once it closed.
      const refused = (): void => (open.current ? returnWords(value) : toComposer())
      const feedback = body.declineFeedback ? text : undefined
      // Queued where steering would cancel the turn's other work.
      const intent = reply.steerInterrupts
        ? undefined
        : nativeChatAnswerSendIntent(reply.sendFollowUp)
      void respond(prompt, { kind: 'option', optionId, feedback }).then(async (result) => {
        if (result === null) {
          refused()
        } else if (feedback === undefined && (await reply.send(text, [], intent)) === false) {
          toComposer()
        }
      }, refused)
    }
  }
}
