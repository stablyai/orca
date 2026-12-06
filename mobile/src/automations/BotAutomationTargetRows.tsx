// Where an agent's automation runs and where its results go: the desktop sidebar's Runs in, Agent and
// Send results to, in its order, offering only the places this agent can send to.
import type { ReactNode } from 'react'
import { CircleOff, Hash, MessageCircle, MessageSquare } from 'lucide-react-native'
import type { AgentType } from '../../../src/shared/agent-status/contracts/agent-status-types'
import { getAgentSessionOptionLaunchCatalog } from '../../../src/shared/agent-session/options/agent-session-option-catalog'
import type { AutomationBotTarget } from '../../../src/shared/automations/automation-definition'
import { botResultsPlace } from '../../../src/shared/automation-bot-target'
import {
  botResultsToChoice,
  botResultsToOf,
  withBotResultsPlace,
  type BotResultsToChoice
} from '../../../src/shared/automations/bot-automation-target-edit'
import { botAutomationSetup } from '../../../src/shared/bots/bot-agent-setup'
import { isBotAgent, type BotAgent } from '../../../src/shared/bot-types'
import type { PickerOption } from '../components/sheets/PickerModal'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { MobileConnectorSourceIcon } from '../bots/MobileConnectorSourceIcon'
import { botAgentLabel } from '../bots/mobile-bot-sheet-copy'
import type { PhoneBot } from '../bots/host-bots-operations'
import type { PresentAutomationSheet } from './AutomationSheets'
import { ListRow } from '../ui/components/ListRow'
import { TextField } from '../ui/components/TextField'
import { Icon, type UiIcon } from '../ui/icon'
import { useUiColors } from '../ui/theme/use-ui-colors'
import {
  AutomationFormGroup,
  AutomationFormSection,
  AutomationSelectField
} from './AutomationControls'

const RUNS_IN_SAVED_CHAT = 'saved-chat'
const SAME_AS_BOT = 'same'

/** "Claude Code · Sonnet 5.5": an agent and the model its launch picks. */
function setupLine(agent: AgentType, model: string | undefined): string {
  const label = model
    ? (getAgentSessionOptionLaunchCatalog(agent)?.models.find((entry) => entry.id === model)
        ?.label ?? model)
    : undefined
  return [botAgentLabel(agent), label].filter(Boolean).join(' · ')
}

/** A select field naming its choice, opening the choices in a picker sheet. */
function ChoiceRow<Value extends string>(props: {
  /** Omitted where the section's header already names it. */
  title?: string
  /** The choice as it reads in the field. */
  shown: string
  sheetTitle: string
  value: Value
  options: PickerOption<Value>[]
  onSelect: (value: Value) => void
  present: PresentAutomationSheet
  disabled?: boolean
}) {
  return (
    <AutomationSelectField
      label={props.title}
      value={props.shown}
      disabled={props.disabled}
      onPress={() =>
        props.present({
          kind: 'picker',
          title: props.sheetTitle,
          options: props.options,
          selected: props.value,
          onSelect: (value) => {
            const option = props.options.find((entry) => entry.value === value)
            if (option) {
              props.onSelect(option.value)
            }
          }
        })
      }
    />
  )
}

export function BotAutomationTargetRows(props: {
  target: AutomationBotTarget
  bot: PhoneBot
  /** The agent it runs as, first in the Runs group. */
  botRow: ReactNode
  /** Only Slack, GitHub or Linear events start it, so each run has a thread to answer in. */
  hasEventThread: boolean
  /** The agent's computer's Orca Cloud binds an event's run to its thread. */
  threadReplies: boolean
  /** The agents its host can start; null until read. */
  agents: readonly BotAgent[] | null
  onChange: (target: AutomationBotTarget) => void
  present: PresentAutomationSheet
  disabled: boolean
}) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const { target, bot, onChange } = props
  const name = bot.name
  const chatLabel = t('automations.botTarget.chat', '{{name}}’s Chat', { name })
  const newLabel = t('automations.botTarget.runsInNew', 'A new conversation each time')
  const savedChatLabel = target.chat
    ? target.chat.title || t('automations.botTarget.runsInUntitledChat', 'An untitled chat')
    : ''
  const runsIn = target.chat ? RUNS_IN_SAVED_CHAT : target.runsIn
  const runsInOptions: PickerOption<string>[] = [
    { value: 'new', label: newLabel },
    { value: 'chat', label: chatLabel },
    // A chat only the CLI picks, so it is offered only once saved.
    ...(target.chat ? [{ value: RUNS_IN_SAVED_CHAT, label: savedChatLabel }] : [])
  ]

  const inChat = target.runsIn !== 'new'
  // An agent this build doesn't know can't have a setup of its own read here either.
  const setup = isBotAgent(bot.agent)
    ? botAutomationSetup(target, {
        agent: bot.agent,
        ...(bot.launch ? { launch: bot.launch } : {})
      })
    : null
  const own = setup?.own ? setup : null
  const sameAs = t('automations.botTarget.agentSameAsBot', 'Same as {{name}}', { name })
  const botLine = setupLine(bot.agent, bot.launch?.model)
  const agentOptions: PickerOption<string>[] = [
    { value: SAME_AS_BOT, label: sameAs, subtitle: botLine },
    ...(props.agents ?? []).map((agent) => ({ value: agent, label: botAgentLabel(agent) })),
    // Its own agent stays offered when the host no longer lists it.
    ...(own && !props.agents?.includes(own.agent)
      ? [{ value: own.agent, label: botAgentLabel(own.agent) }]
      : [])
  ]

  const choice = botResultsToChoice(target.resultsTo)
  const posted = typeof target.resultsTo === 'object' ? target.resultsTo : null
  const threadReady = props.threadReplies && props.hasEventThread && target.runsIn === 'new'
  const icon = (glyph: UiIcon) => () => (
    <Icon icon={glyph} size={20} color={colors.mutedForeground} />
  )
  // Places this agent can't send to yet stay out of the list, unless it already sends there.
  const resultOptions: PickerOption<BotResultsToChoice>[] = [
    { value: 'chat', label: chatLabel, renderIcon: icon(MessageSquare) },
    // A thread answer needs its own conversation each run, and an event that has a thread.
    ...(threadReady || choice === 'thread'
      ? [
          {
            value: 'thread' as const,
            label: t('automations.botTarget.resultsToThread', 'The event’s thread'),
            renderIcon: icon(MessageCircle)
          }
        ]
      : []),
    // A channel post goes through the agent's Slack app, so it needs one.
    ...(bot.slack || choice === 'channel'
      ? [
          {
            value: 'channel' as const,
            label: t('automations.botTarget.resultsToChannel', 'A channel'),
            renderIcon: icon(Hash)
          }
        ]
      : []),
    ...(bot.linear || choice === 'linear'
      ? [
          {
            value: 'linear' as const,
            label: t('automations.botTarget.resultsToLinear', 'A Linear issue'),
            renderIcon: () => <MobileConnectorSourceIcon source="linear" size={16} />
          }
        ]
      : []),
    {
      value: 'none',
      label: t('automations.botTarget.resultsToNone', 'Nowhere'),
      renderIcon: icon(CircleOff)
    }
  ]
  const resultsTitle = t('automations.botTarget.resultsTo', 'Send results to')
  const runsInTitle = t('automations.botTarget.runsIn', 'Runs in')
  const agentTitle = t('automations.botTarget.agent', 'Agent')

  return (
    <>
      <AutomationFormSection header={t('automations.botTarget.runs', 'Runs')}>
        {props.botRow}
        <ChoiceRow
          title={runsInTitle}
          shown={runsInOptions.find((option) => option.value === runsIn)?.label ?? newLabel}
          sheetTitle={runsInTitle}
          value={runsIn}
          options={runsInOptions}
          present={props.present}
          disabled={props.disabled}
          onSelect={(next) => {
            if (next === RUNS_IN_SAVED_CHAT) {
              return
            }
            // A run in a chat stays on that chat's agent, so its own agent goes.
            const { agentSetup, ...rest } = target
            onChange({
              ...rest,
              runsIn: next === 'chat' ? 'chat' : 'new',
              chat: undefined,
              ...(next === 'new' && agentSetup ? { agentSetup } : {})
            })
          }}
        />
        {inChat ? (
          <AutomationSelectField
            label={agentTitle}
            value={t('automations.botTarget.agentInChat', 'This chat’s agent')}
          />
        ) : (
          <ChoiceRow
            title={agentTitle}
            shown={own ? botAgentLabel(own.agent) : botLine}
            sheetTitle={agentTitle}
            value={own ? own.agent : SAME_AS_BOT}
            options={agentOptions}
            present={props.present}
            disabled={props.disabled}
            onSelect={(next) => {
              const { agentSetup, ...rest } = target
              if (next === SAME_AS_BOT) {
                onChange(rest)
              } else if (isBotAgent(next) && next !== own?.agent) {
                onChange({ ...rest, agentSetup: { agent: next } })
              } else if (agentSetup) {
                onChange({ ...rest, agentSetup })
              }
            }}
          />
        )}
      </AutomationFormSection>
      <AutomationFormSection header={resultsTitle}>
        <ChoiceRow
          shown={resultOptions.find((option) => option.value === choice)?.label ?? chatLabel}
          sheetTitle={resultsTitle}
          value={choice}
          options={resultOptions}
          present={props.present}
          disabled={props.disabled}
          onSelect={(next) => {
            if (next !== choice) {
              onChange({ ...target, resultsTo: botResultsToOf(next) })
            }
          }}
        />
        {posted ? (
          <TextField
            label={
              choice === 'channel'
                ? t('automations.botTarget.channelLabel', 'Channel')
                : t('automations.botTarget.linearIssueLabel', 'Linear issue')
            }
            value={botResultsPlace(posted)}
            placeholder={
              choice === 'channel'
                ? t('automations.botTarget.channelPlaceholder', '#channel or a Slack link')
                : t(
                    'automations.botTarget.linearIssuePlaceholder',
                    'Issue key (e.g. ENG-123) or a Linear link'
                  )
            }
            autoCapitalize="none"
            autoCorrect={false}
            disabled={props.disabled}
            onChangeText={(place) =>
              onChange({ ...target, resultsTo: withBotResultsPlace(posted, place) })
            }
          />
        ) : null}
        {/* A run in the Chat itself already left its result there for the agent. */}
        {choice === 'chat' && target.runsIn === 'new' ? (
          <AutomationFormGroup>
            <ListRow
              title={t('automations.botTarget.letBotReact', 'Let {{name}} react', { name })}
              subtitle={t(
                'automations.botTarget.letBotReactHelp',
                'Each result starts a turn so {{name}} can act on it.',
                { name }
              )}
              subtitleLines={2}
              disabled={props.disabled}
              toggle={{
                value: target.letBotReact === true,
                onValueChange: (letBotReact) => onChange({ ...target, letBotReact }),
                disabled: props.disabled
              }}
            />
          </AutomationFormGroup>
        ) : null}
      </AutomationFormSection>
    </>
  )
}
