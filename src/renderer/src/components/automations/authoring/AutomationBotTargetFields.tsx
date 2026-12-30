import { useId } from 'react'
import { Collapse } from '@/components/ui/collapse'
import { Switch } from '@/components/ui/switch'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { botRefKey } from '@/lib/bot-hosts'
import type { AutomationBotTarget } from '../../../../../shared/automations/automation-definition'
import { AUTOMATION_EDITOR_SECTION_LABEL_CLASS, Field } from '../automation-page-parts'
import { AutomationResultsPicker, type ResultsPickerBot } from './AutomationResultsPicker'
import { botTargetChatTitle } from './automation-bot-runs-in-chat'

type AutomationBotTargetFieldsProps = {
  attempted?: boolean
  target: AutomationBotTarget
  bot: ResultsPickerBot | null
  /** Only connected apps' events start it, so each run has a thread to answer in. */
  hasEventThread: boolean
  /** The host, or its Orca Cloud, binds an event's run to its thread. */
  threadReplies: boolean
  /** Shown after Runs in, which decides whether a run can pick its own agent. */
  agentField?: React.ReactNode
  onChange: (target: AutomationBotTarget) => void
}

const RUNS_IN_SAVED_CHAT = 'saved-chat'

/** Where a bot automation's runs happen and where their results go. */
export function AutomationBotTargetFields({
  attempted,
  target,
  bot,
  hasEventThread,
  threadReplies,
  agentField,
  onChange
}: AutomationBotTargetFieldsProps): React.JSX.Element {
  const t = useTranslate()
  const botName = bot?.name ?? ''
  const chatLabel = t('automations.botTarget.chat', "{{name}}'s Chat", { name: botName })
  const reactId = useId()
  const runsInLabel = t('automations.botTarget.runsIn', 'Runs in')
  return (
    <div className="flex flex-col gap-4">
      <Field labelClassName={AUTOMATION_EDITOR_SECTION_LABEL_CLASS} label={runsInLabel}>
        <Select
          value={target.chat ? RUNS_IN_SAVED_CHAT : target.runsIn}
          onValueChange={(next: AutomationBotTarget['runsIn'] | typeof RUNS_IN_SAVED_CHAT) => {
            if (next !== RUNS_IN_SAVED_CHAT) {
              // A run in a chat stays on that chat's agent, so its own agent goes.
              const { agentSetup, ...rest } = target
              onChange({
                ...rest,
                runsIn: next,
                chat: undefined,
                reportChatId: undefined,
                ...(next === 'new' && agentSetup ? { agentSetup } : {})
              })
            }
          }}
        >
          <SelectTrigger aria-label={runsInLabel} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" side="bottom" align="start" sideOffset={4}>
            <SelectItem value="new">
              {t('automations.botTarget.runsInNew', 'A new conversation each time')}
            </SelectItem>
            <SelectItem value="chat">{chatLabel}</SelectItem>
            {/* A chat named with --runs-in chat:<id>; only the CLI picks one, so it is offered only once saved. */}
            {target.chat ? (
              <SelectItem value={RUNS_IN_SAVED_CHAT}>{botTargetChatTitle(target.chat)}</SelectItem>
            ) : null}
          </SelectContent>
        </Select>
      </Field>
      {agentField}
      <Field
        labelClassName={AUTOMATION_EDITOR_SECTION_LABEL_CLASS}
        label={t('automations.botTarget.resultsTo', 'Send results to')}
      >
        <div className="flex flex-col">
          <AutomationResultsPicker
            // Another bot has other places.
            key={bot ? botRefKey(bot) : target.botId}
            attempted={attempted}
            target={target}
            bot={bot}
            hasEventThread={hasEventThread}
            threadReplies={threadReplies}
            onChange={onChange}
          />
          {/* A run in the Chat itself already left its result there for the bot. */}
          <Collapse
            open={target.resultsTo === 'chat' && target.runsIn === 'new' && !target.reportChatId}
          >
            <div className="pt-1.5">
              <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <label htmlFor={reactId} className="text-sm">
                    {t('automations.botTarget.letBotReact', 'Let {{name}} react', {
                      name: botName
                    })}
                  </label>
                  <p className="text-xs text-muted-foreground">
                    {t(
                      'automations.botTarget.letBotReactHelp',
                      'Each result starts a turn so {{name}} can act on it.',
                      { name: botName }
                    )}
                  </p>
                </div>
                <Switch
                  id={reactId}
                  checked={target.letBotReact === true}
                  onCheckedChange={(letBotReact) => onChange({ ...target, letBotReact })}
                />
              </div>
            </div>
          </Collapse>
        </div>
      </Field>
    </div>
  )
}
