import { botTargetError } from './automation-validation'
import { useFieldError } from '@/components/ui/field-error'
import { useId } from 'react'
import { MessageSquare } from 'lucide-react'
import { Collapse } from '@/components/ui/collapse'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import type { AutomationBotTarget } from '../../../../../shared/automations/automation-definition'
import type { Bot } from '../../../../../shared/bot-types'
import { AUTOMATION_EDITOR_SECTION_LABEL_CLASS, Field } from '../automation-page-parts'
import { BOT_CHAT_ID_PREFIX } from '#shared/bots/chats/bot-chat-row'
import { botResultsPlace } from '../../../../../shared/automation-bot-target'
import {
  botResultsToChoice,
  botResultsToOf,
  withBotResultsPlace,
  type BotResultsToChoice
} from '../../../../../shared/automations/bot-automation-target-edit'
import { botResultApps, type BotChatAppLinks } from '#shared/connectors/chat-app-registry'
import { AUTOMATION_RESULT_APPS_RUNTIME_CAPABILITY } from '#shared/automations/automation-runtime-capabilities'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { useBotHostHas } from '@/lib/bot-host-status'
import { botTargetChatTitle } from './automation-bot-runs-in-chat'

type AutomationBotTargetFieldsProps = {
  attempted?: boolean
  target: AutomationBotTarget
  bot: (Pick<Bot, 'name' | 'linear' | 'hostId'> & BotChatAppLinks) | null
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
  const threadReady = threadReplies && hasEventThread && target.runsIn === 'new'
  const botName = bot?.name ?? ''
  const anyApp = useBotHostHas(
    bot?.hostId ?? LOCAL_EXECUTION_HOST_ID,
    AUTOMATION_RESULT_APPS_RUNTIME_CAPABILITY
  )
  const channelApps = bot ? botResultApps(bot).filter((app) => anyApp || app === 'slack') : []
  const chatLabel = t('automations.botTarget.chat', "{{name}}'s Chat", { name: botName })
  const choice = botResultsToChoice(target.resultsTo)
  const posted = typeof target.resultsTo === 'object' ? target.resultsTo : null
  const placeField = useFieldError(attempted ? botTargetError(target) : null)
  const reactId = useId()
  const runsInLabel = t('automations.botTarget.runsIn', 'Runs in')
  const resultsToLabel = t('automations.botTarget.resultsTo', 'Send results to')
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
      <Field labelClassName={AUTOMATION_EDITOR_SECTION_LABEL_CLASS} label={resultsToLabel}>
        <div className="flex flex-col">
          <Select
            value={target.reportChatId ? 'report' : choice}
            onValueChange={(next: BotResultsToChoice | 'report') => {
              if (next !== 'report') {
                onChange({ ...target, reportChatId: undefined, resultsTo: botResultsToOf(next) })
              }
            }}
          >
            <SelectTrigger aria-label={resultsToLabel} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" side="bottom" align="start" sideOffset={4}>
              {target.reportChatId ? (
                <SelectItem value="report">
                  {BOT_CHAT_ID_PREFIX}
                  {target.reportChatId}
                </SelectItem>
              ) : null}
              <SelectItem value="chat">
                <MessageSquare className="size-3.5" />
                {chatLabel}
              </SelectItem>
              {/* A thread answer needs its own conversation each run, and an event that has a thread. */}
              <SelectItem value="thread" disabled={!threadReady && choice !== 'thread'}>
                {threadReady
                  ? t('automations.botTarget.resultsToThread', "The event's thread")
                  : threadReplies
                    ? t(
                        'automations.botTarget.resultsToThreadNeedsEvents',
                        "The event's thread (only events, new conversation)"
                      )
                    : t(
                        'automations.botTarget.resultsToThreadUnsupported',
                        "The event's thread (Orca Cloud doesn't support this yet)"
                      )}
              </SelectItem>
              {/* A channel post goes through a chat app the bot is in, so it needs one. */}
              <SelectItem
                value="channel"
                disabled={channelApps.length === 0 && choice !== 'channel'}
              >
                {channelApps.length > 0 || choice === 'channel'
                  ? t('automations.botTarget.resultsToChannel', 'A channel')
                  : t(
                      'automations.botTarget.resultsToChannelNeedsSlack',
                      'A channel (connect Slack first)'
                    )}
              </SelectItem>
              {/* A comment goes through Orca's Linear app, so the bot must be on Linear. */}
              <SelectItem value="linear" disabled={!bot?.linear && choice !== 'linear'}>
                {bot?.linear
                  ? t('automations.botTarget.resultsToLinear', 'A Linear issue')
                  : t(
                      'automations.botTarget.resultsToLinearNeedsLinear',
                      'A Linear issue (connect Linear first)'
                    )}
              </SelectItem>
              {/* CLI-saved --results-to owner; offered only once saved, with no new desktop picker. */}
              {target.resultsTo === 'owner' ? (
                <SelectItem value="owner">{botResultsPlace('owner')}</SelectItem>
              ) : null}
              <SelectItem value="none">
                {t('automations.botTarget.resultsToNone', 'Nowhere')}
              </SelectItem>
            </SelectContent>
          </Select>
          <Collapse open={Boolean(posted)}>
            <div className="space-y-1.5 pt-1.5">
              {posted ? (
                <Input
                  {...placeField.props}
                  value={botResultsPlace(posted)}
                  placeholder={
                    choice === 'channel'
                      ? channelApps.some((app) => app !== 'slack')
                        ? t(
                            'automations.botTarget.anyChannelPlaceholder',
                            'Name of a channel or group'
                          )
                        : t('automations.botTarget.channelPlaceholder', '#channel or a Slack link')
                      : t(
                          'automations.botTarget.linearIssuePlaceholder',
                          'Issue key (e.g. ENG-123) or a Linear link'
                        )
                  }
                  aria-label={
                    choice === 'channel'
                      ? t('automations.botTarget.channelLabel', 'Channel')
                      : t('automations.botTarget.linearIssueLabel', 'Linear issue')
                  }
                  onChange={(event) =>
                    onChange({
                      ...target,
                      resultsTo: withBotResultsPlace(posted, event.target.value)
                    })
                  }
                />
              ) : null}
              {placeField.hint}
            </div>
          </Collapse>
          {/* A run in the Chat itself already left its result there for the bot. */}
          <Collapse open={choice === 'chat' && target.runsIn === 'new' && !target.reportChatId}>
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
