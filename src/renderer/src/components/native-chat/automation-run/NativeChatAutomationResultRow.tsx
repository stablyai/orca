import { useContext, useEffect, useRef } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { openBotAutomation } from '@/components/bots/bot-automation-open'
import { useBotForChat } from '@/components/bots/bot-workspace'
import { useBotActivity } from '@/components/bots/use-bot-activity'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import {
  AUTOMATION_RESULT_NOTE_COPY as COPY,
  automationResultNoteClientMessageId,
  type AutomationResultNote
} from '../../../../../shared/bots/bot-automation-result-note'
import { withoutNativeChatVisualDirectiveLines } from '../../../../../shared/native-chat/visuals/native-chat-visual-directive'
import {
  automationRowMark,
  type AutomationRowMark
} from '../../../../../shared/automations/automation-chat-row'
import { NativeChatMarkdown } from '../markdown/NativeChatMarkdown'
import { NativeChatCodeBlock } from '../markdown/code/NativeChatCodeBlock'
import { NativeChatReplyAction } from '../messages/actions/NativeChatReplyAction'
import { NativeChatReplyBotContext } from '../composer/reply/native-chat-reply-context'
import { clearNativeChatAutomationResultReplyTarget } from '../composer/reply/native-chat-reply-target'
import { nativeChatPrimaryComposer } from '../composer/focus/native-chat-composer-destination'
import { NATIVE_CHAT_ROW_LANDING_RING } from '../messages/rows/native-chat-row-landing-ring'
import { useNativeChatVisualOwner } from '../media/visuals/native-chat-visual-owner'
import { useNativeChatDisclosure } from '../messages/disclosure/native-chat-disclosure-store'
import { useAutomationRunWording } from './automation-run-wording'
import { RUN_LINK_BUTTON } from './automation-run-link-button'
import { NativeChatAutomationRowFrame, ROW_NOTE } from './NativeChatAutomationRowFrame'

// The note carries no rules; past every schedule, so no schedule is worded.
const NO_RULES = { dtstart: Number.MAX_SAFE_INTEGER, rrule: '' }

/** Its automation's mark while the bot still has it; else what the note recorded. */
function useResultMark(note: AutomationResultNote): AutomationRowMark {
  const owner = useNativeChatVisualOwner()
  const bot = useBotForChat(owner)
  const row = useBotActivity(bot).automations.find(
    (entry) => entry.automation.id === note.automationId
  )
  if (row) {
    return automationRowMark(row.automation)
  }
  return note.trigger === 'schedule' ? 'schedule' : 'event'
}

/** An automation run's result in its bot's Chat, as its row; opens into the result. */
export function NativeChatAutomationResultRow({
  note,
  cleared = false,
  messageId
}: {
  note: AutomationResultNote
  /** A later /clear left it unread for good. */
  cleared?: boolean
  /** The transcript message drawing this note; Reply jumps back to it. */
  messageId?: string
}): React.JSX.Element {
  const t = useTranslate()
  const replyBot = useContext(NativeChatReplyBotContext)
  const owner = useNativeChatVisualOwner()
  const { say } = useAutomationRunWording(NO_RULES)
  const { open, setOpen } = useNativeChatDisclosure(`automation-result:${note.runId}`, false)
  const finished = note.outcome === 'finished'
  const label = note.trigger === 'schedule' ? say('scheduled') : say('event')
  const status = finished ? say('finished') : say('couldNotFinish')
  const replyMessageId = messageId ?? automationResultNoteClientMessageId(note.runId)
  const replyText = withoutNativeChatVisualDirectiveLines(note.result)
  // A cleared result will not go to the bot, so neither Reply path offers to quote it to it.
  const replyExcluded = cleared && note.readWith === undefined
  const rowRef = useRef<HTMLDivElement>(null)
  // Committed clearance revokes a quote staged while eligible; a refused /clear lands no
  // divider, so this never runs for one and its reply stays.
  useEffect(() => {
    if (!replyExcluded) {
      return
    }
    const root = rowRef.current?.closest<HTMLElement>('[data-native-chat-root]') ?? null
    const composer = nativeChatPrimaryComposer(root)
    if (composer) {
      clearNativeChatAutomationResultReplyTarget(composer.scopeKey, replyMessageId)
    }
  }, [replyExcluded, replyMessageId])
  return (
    <div
      ref={rowRef}
      data-native-chat-message-id={replyMessageId}
      data-native-chat-message-author="agent"
      data-native-chat-automation-result=""
      data-native-chat-reply-unavailable={replyExcluded ? '' : undefined}
      className={`relative ${NATIVE_CHAT_ROW_LANDING_RING}`}
    >
      <NativeChatAutomationRowFrame
        mark={useResultMark(note)}
        lead={label}
        name={note.automationName}
        status={status}
        failed={!finished}
        timestamp={note.at}
        open={open}
        onToggle={() => setOpen(!open)}
        action={
          replyText.trim() && !replyExcluded ? (
            <NativeChatReplyAction
              source={{
                messageId: replyMessageId,
                author: 'agent',
                text: replyText,
                // Same attribution as right-click Reply: this chat's bot id, the note's recorded name.
                ...(replyBot?.botId ? { botId: replyBot.botId } : null),
                botName: note.botName || replyBot?.botName,
                automationResult: true
              }}
            />
          ) : null
        }
      >
        <>
          <NativeChatMarkdown
            content={note.result}
            variant="document"
            renderCodeBlock={NativeChatCodeBlock}
            className="text-sm text-card-foreground"
          />
          <p className={`${ROW_NOTE} mt-2`}>
            {note.readWith !== undefined
              ? t('components.native-chat.automationResult.read', COPY.read, {
                  name: note.botName
                })
              : cleared
                ? t('components.native-chat.automationResult.cleared', COPY.cleared, {
                    name: note.botName
                  })
                : t('components.native-chat.automationResult.notRead', COPY.notRead, {
                    name: note.botName
                  })}
          </p>
          <div className="mt-2">
            <button
              type="button"
              className={RUN_LINK_BUTTON}
              onClick={() =>
                openBotAutomation(
                  getRuntimeTargetHostId(owner?.target ?? { kind: 'local' }),
                  note.automationId,
                  note.runId
                )
              }
            >
              {t('components.native-chat.automationResult.openRun', COPY.openRun)}
            </button>
          </div>
        </>
      </NativeChatAutomationRowFrame>
    </div>
  )
}
