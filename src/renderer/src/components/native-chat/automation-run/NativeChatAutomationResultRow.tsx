import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { openBotAutomation } from '@/components/bots/automations/bot-automation-open'
import { useBotForChat } from '@/lib/bots/workspaces/bot-workspace'
import { useBotActivity } from '@/components/bots/work/use-bot-activity'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import {
  AUTOMATION_RESULT_NOTE_COPY as COPY,
  sentPostLine,
  type AutomationResultNote
} from '#shared/bots/automations/bot-automation-result-note'
import {
  automationResultMark,
  automationRowMark,
  type AutomationRowMark
} from '#shared/automations/automation-chat-row'
import { NativeChatMarkdown } from '../markdown/NativeChatMarkdown'
import { NativeChatCodeBlock } from '../markdown/code/NativeChatCodeBlock'
import { useNativeChatVisualOwner } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import { useNativeChatDisclosure } from '../messages/disclosure/native-chat-disclosure-store'
import { useAutomationRunWording } from './automation-run-wording'
import { RUN_LINK_BUTTON } from './automation-run-link-button'
import { NativeChatAutomationRowFrame, ROW_NOTE } from './NativeChatAutomationRowFrame'

// A page paints itself in the chat's canvas; here that is the opened row's own fill. The base is read one
// element up, since a variable can't name itself, and --chat-pane is see-through over a theme image.
const PAGE_BASE = '[--chat-page-base:var(--chat-canvas)]'
const PAGE_ON_CARD =
  '[--chat-canvas:color-mix(in_srgb,var(--foreground)_3.5%,var(--chat-page-base))] dark:[--chat-canvas:color-mix(in_srgb,var(--foreground)_4.5%,var(--chat-page-base))]'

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
  return automationResultMark(note)
}

/** An automation run's result in its bot's Chat, as its row; opens into the result. */
export function NativeChatAutomationResultRow({
  note,
  cleared = false
}: {
  note: AutomationResultNote
  /** A later /clear left it unread for good. */
  cleared?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const owner = useNativeChatVisualOwner()
  const { say } = useAutomationRunWording(NO_RULES)
  const { open, setOpen } = useNativeChatDisclosure(`automation-result:${note.runId}`, false)
  const finished = note.outcome === 'finished'
  const sentHere = note.outcome === 'sentHere'
  const label = note.trigger === 'schedule' ? say('scheduled') : say('event')
  // Without the run's own chat there is no folder to read its pages from.
  const pages = owner && note.sessionId ? note.resultWithPages : undefined
  const status = finished ? say('finished') : say('couldNotFinish')
  return (
    <NativeChatAutomationRowFrame
      mark={useResultMark(note)}
      lead={sentHere ? note.automationName : label}
      name={sentHere ? sentPostLine(note) : note.automationName}
      status={sentHere ? null : status}
      failed={note.outcome === 'couldNotFinish'}
      timestamp={note.at}
      open={open}
      onToggle={() => setOpen(!open)}
      // Cut at four lines, a page would show only its heading.
      clampDetails={pages === undefined}
    >
      <>
        <div className={pages === undefined ? undefined : PAGE_BASE}>
          <NativeChatMarkdown
            content={pages ?? note.result}
            visualMessageId={pages === undefined ? undefined : note.runId}
            visualSessionId={note.sessionId}
            variant="document"
            renderCodeBlock={NativeChatCodeBlock}
            className={cn('text-sm text-card-foreground', pages !== undefined && PAGE_ON_CARD)}
          />
        </div>
        {note.untold ? null : (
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
        )}
        {sentHere ? null : (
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
        )}
      </>
    </NativeChatAutomationRowFrame>
  )
}
