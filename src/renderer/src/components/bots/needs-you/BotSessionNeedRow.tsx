import { useLayoutEffect } from 'react'
import { toast } from 'sonner'
import { botTarget, type BotOnHost } from '@/lib/bot-hosts'
import {
  botLinkManualSelectionGeneration,
  selectBotLinkPrompt,
  useBotLinkItemTarget
} from '@/lib/agent-session/open/bot-link-item-target'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { approvalDetailChip } from '../../../../../shared/agent-session/requests/prompts/agent-session-approval-detail-chip'
import { approvalJournalTitleTranslated } from '../../native-chat/prompts/native-chat-interactive-prompt'
import { botErrorMessage } from '../core/bot-presentation'
import { useBotSessionPrompt } from './use-bot-session-prompt'
import { useStructuredAgentSessionAsyncQuestionSkip } from '../../native-chat/prompts/use-structured-agent-session-async-question-skip'
import { NeedRow } from './BotNeedRow'
import { isBotGroupMemberSession } from '../../../../../shared/bots/groups/bot-group'

export type ReportApproval = (key: string, approval: boolean) => void

/** A chat waiting on the owner, said as its prompt reads: an approval, a question, else waiting. */
export function SessionNeedRow({
  bot,
  needKey,
  title,
  sessionId,
  onOpen,
  onApproval
}: {
  bot: BotOnHost
  needKey: string
  title: string
  sessionId: string
  onOpen: () => void | boolean | Promise<boolean>
  onApproval: ReportApproval
}): React.JSX.Element {
  const t = useTranslate()
  const { prompt } = useBotSessionPrompt(bot, sessionId)
  const { awaiting, save } = useStructuredAgentSessionAsyncQuestionSkip(botTarget(bot), sessionId)
  const approval = prompt?.body.kind === 'approval'
  // Before paint, so an approval sorts first without showing in its old place.
  useLayoutEffect(() => {
    if (!approval) {
      return undefined
    }
    onApproval(needKey, true)
    return () => onApproval(needKey, false)
  }, [approval, needKey, onApproval])
  const asyncItemId =
    isBotGroupMemberSession(sessionId) && !prompt && awaiting ? awaiting.itemId : undefined
  const action = {
    label: t('bots.needs.open', 'Open'),
    onOpen: () => {
      const link = selectBotLinkPrompt(sessionId, prompt?.itemId)
      if (asyncItemId === undefined) {
        onOpen()
        return
      }
      const generation = botLinkManualSelectionGeneration()
      const publish = (): void => {
        if (
          botLinkManualSelectionGeneration() !== generation ||
          useBotLinkItemTarget.getState().prompt !== link
        ) {
          return
        }
        selectBotLinkPrompt(sessionId, prompt?.itemId, asyncItemId)
      }
      let opened: void | boolean | Promise<boolean>
      try {
        opened = onOpen()
      } catch {
        return
      }
      if (opened === true) {
        publish()
        return
      }
      if (opened && typeof opened === 'object') {
        void opened.then(
          (didOpen) => {
            if (didOpen === true) {
              publish()
            }
          },
          () => {}
        )
      }
    }
  }
  if (prompt?.body.kind === 'approval') {
    const { body } = prompt
    return (
      <NeedRow
        kind="approval"
        title={title}
        detail={permissionNeedText(t, approvalJournalTitleTranslated(body) || null)}
        code={body.detail ? approvalDetailChip(body.detail) : null}
        action={action}
      />
    )
  }
  // The question the chat waits on without stopping, as its host publishes it; Skip settles it here.
  const asked = prompt ? null : awaiting
  return (
    <NeedRow
      kind="question"
      title={title}
      detail={
        prompt?.body.kind === 'question'
          ? prompt.body.question
          : asked?.text || t('bots.needs.waiting', 'Waiting for you')
      }
      action={action}
      skip={
        asked && save
          ? {
              label: t('components.native-chat.question.skip', 'Skip'),
              onOpen: () =>
                void save(asked.itemId).catch((error: unknown) =>
                  toast.error(botErrorMessage(error))
                )
            }
          : null
      }
    />
  )
}

/** "Permission · Bash" when the tool is known, else what any approval says. */
export function permissionNeedText(t: Translate, tool: string | null): string {
  return tool
    ? t('bots.needs.permissionTool', 'Permission · {{tool}}', { tool })
    : t('bots.needs.permission', 'Permission needed')
}
