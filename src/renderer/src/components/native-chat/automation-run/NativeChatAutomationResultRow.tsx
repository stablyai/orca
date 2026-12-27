import { Checkbox } from '@/components/ui/checkbox'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { openBotAutomation } from '@/components/bots/automations/bot-automation-open'
import { useBotForChat } from '@/lib/bots/workspaces/bot-workspace'
import { useBotActivity } from '@/components/bots/work/use-bot-activity'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import {
  AUTOMATION_RESULT_NOTE_COPY as COPY,
  type AutomationResultNote
} from '../../../../../shared/bots/automations/bot-automation-result-note'
import {
  automationRowMark,
  type AutomationRowMark
} from '../../../../../shared/automations/automation-chat-row'
import { NativeChatMarkdown } from '../markdown/NativeChatMarkdown'
import { NativeChatCodeBlock } from '../markdown/code/NativeChatCodeBlock'
import { useNativeChatVisualOwner } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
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

// All rows edit one saved list. Read it only after the previous write has reached the store.
let expansionWrite = Promise.resolve()

function setAutomationExpansion(key: string, expanded: boolean): void {
  const save = async (): Promise<void> => {
    const before = useAppStore.getState().settings?.nativeChatExpandedAutomationResults
    const keys = new Set(before)
    if (expanded) {
      keys.add(key)
    } else {
      keys.delete(key)
    }
    let acknowledged: string[] | undefined
    try {
      await appStoreActions.updateSettingsOrThrow(
        { nativeChatExpandedAutomationResults: [...keys] },
        (settings) => {
          acknowledged = settings.nativeChatExpandedAutomationResults
        }
      )
    } catch (error) {
      console.error('Failed to save the automation expansion preference:', error)
      return
    }
    // An unrelated write may supersede publication of the full snapshot. Recover only
    // this acknowledged list, and only while another update has not replaced it.
    if (acknowledged) {
      useAppStore.setState((state) =>
        state.settings && state.settings.nativeChatExpandedAutomationResults === before
          ? { settings: { ...state.settings, nativeChatExpandedAutomationResults: acknowledged } }
          : state
      )
    }
  }
  expansionWrite = expansionWrite.then(save, save)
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
  const hostId = getRuntimeTargetHostId(owner?.target ?? { kind: 'local' })
  const automationKey = JSON.stringify([hostId, note.automationId])
  const expandedByDefault = useAppStoreKey(
    'settings',
    (settings) => settings?.nativeChatExpandedAutomationResults?.includes(automationKey) === true
  )
  const { open, setOpen } = useNativeChatDisclosure(
    `automation-result:${note.runId}`,
    expandedByDefault
  )
  const finished = note.outcome === 'finished'
  const label = note.trigger === 'schedule' ? say('scheduled') : say('event')
  const status = finished ? say('finished') : say('couldNotFinish')
  return (
    <NativeChatAutomationRowFrame
      mark={useResultMark(note)}
      lead={label}
      name={note.automationName}
      status={status}
      failed={!finished}
      timestamp={note.at}
      open={open}
      onToggle={() => setOpen(!open)}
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
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
          <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <Checkbox
              size="sm"
              checked={expandedByDefault}
              onCheckedChange={(checked) => setAutomationExpansion(automationKey, checked === true)}
            />
            {t(
              'components.native-chat.automationResult.expandByDefault',
              'Expand results from this automation by default'
            )}
          </label>
          <button
            type="button"
            className={RUN_LINK_BUTTON}
            onClick={() => openBotAutomation(hostId, note.automationId, note.runId)}
          >
            {t('components.native-chat.automationResult.openRun', COPY.openRun)}
          </button>
        </div>
      </>
    </NativeChatAutomationRowFrame>
  )
}
