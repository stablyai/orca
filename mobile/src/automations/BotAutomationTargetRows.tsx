// Where an agent's automation runs and where its results go: the desktop sidebar's Runs in, Agent and
// Send results to, in its order, offering only the places this agent can send to.
import type { ReactNode } from 'react'
import { CircleOff, Hash, MessageCircle, MessageSquare } from 'lucide-react-native'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import { getAgentSessionOptionLaunchCatalog } from '#shared/agent-session/options/agent-session-option-catalog'
import type { AutomationBotTarget } from '#shared/automations/automation-definition'
import { botResultsPlace } from '#shared/automation-bot-target'
import {
  botResultsToChoice,
  botResultsToOf,
  withBotResultsPlace,
  type BotResultsToChoice
} from '#shared/automations/bot-automation-target-edit'
import {
  AUTOMATION_RESULT_APPS_RUNTIME_CAPABILITY,
  AUTOMATION_RESULT_PLACES_RUNTIME_CAPABILITY
} from '#shared/automations/automation-runtime-capabilities'
import { useRouteCapability } from '../worktree/execution-hosts/use-route-capability'
import { botResultApps } from '#shared/connectors/chat-app-registry'
import { botAutomationSetup } from '#shared/bots/settings/bot-agent-setup'
import { isBotAgent, type BotAgent } from '#shared/bot-types'
import { ListGroup, ListRow, SectionHeader } from '../components/list/ListGroup'
import { BOT_CHAT_ID_PREFIX } from '#shared/bots/chats/bot-chat-row'
import type { PickerOption } from '../components/sheets/PickerModal'
import { FieldTextInput } from '../components/composer-input/FieldTextInput'
import { SwitchRow } from '../host-screen/workspace-options/workspace-option-rows'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { MobileConnectorSourceIcon } from '../bots/connectors/MobileConnectorSourceIcon'
import { useBotAgentLabels } from '../bots/core/mobile-bot-sheet-copy'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { PhoneBot } from '../bots/core/host-bots-operations'
import { automationStylesSheet } from './automation-styles'
import type { PresentAutomationSheet } from './AutomationSheets'
import { BotResultsGroup } from './BotAutomationResults'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { useThemedStyles } from '../theme/themed-styles'

const RUNS_IN_SAVED_CHAT = 'saved-chat'
const SAME_AS_BOT = 'same'

/** "Claude Code · Sonnet 5.5": an agent and the model its launch picks. */
function setupLine(
  agent: AgentType,
  model: string | undefined,
  agentLabel: (agent: AgentType) => string
): string {
  const label = model
    ? (getAgentSessionOptionLaunchCatalog(agent)?.models.find((entry) => entry.id === model)
        ?.label ?? model)
    : undefined
  return [agentLabel(agent), label].filter(Boolean).join(' · ')
}

/** A row that reads as its choice, opening the choices in a sheet. */
function ChoiceRow<Value extends string>(props: {
  title: string
  subtitle?: string
  sheetTitle: string
  value: Value
  options: PickerOption<Value>[]
  onSelect: (value: Value) => void
  present: PresentAutomationSheet
  disabled?: boolean
}) {
  return (
    <ListRow
      title={props.title}
      subtitle={props.subtitle}
      accessibilityLabel={props.subtitle ? `${props.title}, ${props.subtitle}` : undefined}
      picker={!props.disabled}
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
  client: RpcClient | null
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
  const styles = useThemedStyles(automationStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const { target, bot, onChange } = props
  const name = bot.name
  const chatLabel = t('automations.botTarget.chat', "{{name}}'s Chat", { name })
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
  const agentLabel = useBotAgentLabels()
  const sameAs = t('automations.botTarget.agentSameAsBot', 'Same as {{name}}', { name })
  const botLine = setupLine(bot.agent, bot.launch?.model, agentLabel)
  const agentOptions: PickerOption<string>[] = [
    { value: SAME_AS_BOT, label: sameAs, subtitle: botLine },
    ...(props.agents ?? []).map((agent) => ({ value: agent, label: agentLabel(agent) })),
    // Its own agent stays offered when the host no longer lists it.
    ...(own && !props.agents?.includes(own.agent)
      ? [{ value: own.agent, label: agentLabel(own.agent) }]
      : [])
  ]

  const choice = botResultsToChoice(target.resultsTo)
  const anyApp = useRouteCapability(AUTOMATION_RESULT_APPS_RUNTIME_CAPABILITY)
  // An older computer lists no places, so there one is still typed under the menu.
  const hasList = useRouteCapability(AUTOMATION_RESULT_PLACES_RUNTIME_CAPABILITY)
  const channelApps = botResultApps(bot).filter((app) => anyApp || app === 'slack')
  const posted = typeof target.resultsTo === 'object' ? target.resultsTo : null
  const threadReady = props.threadReplies && props.hasEventThread && target.runsIn === 'new'
  const icon = (Icon: typeof MessageSquare) => () => (
    <Icon size={18} color={colors.textSecondary} strokeWidth={1.8} />
  )
  // Places this agent can't send to yet stay out of the list, unless it already sends there.
  const resultOptions: PickerOption<BotResultsToChoice | 'report'>[] = [
    ...(target.reportChatId
      ? [
          {
            value: 'report' as const,
            label: `${BOT_CHAT_ID_PREFIX}${target.reportChatId}`,
            renderIcon: icon(MessageSquare)
          }
        ]
      : []),
    { value: 'chat', label: chatLabel, renderIcon: icon(MessageSquare) },
    // A thread answer needs its own conversation each run, and an event that has a thread.
    ...(threadReady || choice === 'thread'
      ? [
          {
            value: 'thread' as const,
            label: t('automations.botTarget.resultsToThread', "The event's thread"),
            renderIcon: icon(MessageCircle)
          }
        ]
      : []),
    // A channel post goes through a chat app the agent is in, so it needs one.
    ...(channelApps.length > 0 || choice === 'channel'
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
    ...(target.resultsTo === 'owner'
      ? [
          {
            value: 'owner' as const,
            label: t('automations.results.ownerDm', 'Your DM'),
            renderIcon: icon(MessageSquare)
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
  // A run in the Chat itself already left its result there for the agent.
  const letReact =
    choice === 'chat' && target.runsIn === 'new' && !target.reportChatId ? (
      <SwitchRow
        label={t('automations.botTarget.letBotReact', 'Let {{name}} react', { name })}
        detail={t(
          'automations.botTarget.letBotReactHelp',
          'Each result starts a turn so {{name}} can act on it.',
          { name }
        )}
        value={target.letBotReact === true}
        onChange={(letBotReact) => onChange({ ...target, letBotReact })}
        disabled={props.disabled}
      />
    ) : null

  return (
    <>
      <SectionHeader title={t('automations.botTarget.runs', 'Runs')} />
      <ListGroup>
        {props.botRow}
        <ChoiceRow
          title={runsInTitle}
          subtitle={runsInOptions.find((option) => option.value === runsIn)?.label ?? newLabel}
          sheetTitle={runsInTitle}
          value={runsIn}
          options={runsInOptions}
          present={props.present}
          disabled={props.disabled}
          onSelect={(next) => {
            if (next === runsIn || next === RUNS_IN_SAVED_CHAT) {
              return
            }
            // A run in a chat stays on that chat's agent, so its own agent goes.
            const { agentSetup, ...rest } = target
            onChange({
              ...rest,
              runsIn: next === 'chat' ? 'chat' : 'new',
              chat: undefined,
              reportChatId: undefined,
              ...(next === 'new' && agentSetup ? { agentSetup } : {})
            })
          }}
        />
        {inChat ? (
          <ListRow
            title={agentTitle}
            subtitle={t('automations.botTarget.agentInChat', 'This chat’s agent')}
          />
        ) : (
          <ChoiceRow
            title={agentTitle}
            subtitle={own ? agentLabel(own.agent) : botLine}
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
      </ListGroup>
      <SectionHeader title={resultsTitle} />
      {hasList ? (
        <BotResultsGroup
          // Another agent has other places.
          key={bot.id}
          asked={{
            client: props.client,
            target,
            bot,
            anyApp,
            hasEventThread: props.hasEventThread,
            threadReplies: props.threadReplies,
            onChange
          }}
          present={props.present}
          disabled={props.disabled}
        >
          {letReact}
        </BotResultsGroup>
      ) : (
        <ListGroup>
          <ChoiceRow
            title={
              resultOptions.find(
                (option) => option.value === (target.reportChatId ? 'report' : choice)
              )?.label ?? chatLabel
            }
            sheetTitle={resultsTitle}
            value={target.reportChatId ? 'report' : choice}
            options={resultOptions}
            present={props.present}
            disabled={props.disabled}
            onSelect={(next) => {
              if (next !== 'report' && (next !== choice || target.reportChatId)) {
                onChange({ ...target, reportChatId: undefined, resultsTo: botResultsToOf(next) })
              }
            }}
          />
          {letReact}
        </ListGroup>
      )}
      {posted && !hasList ? (
        <FieldTextInput
          style={[styles.input, styles.placeField]}
          value={botResultsPlace(posted)}
          placeholder={
            choice === 'channel'
              ? channelApps.some((app) => app !== 'slack')
                ? t('automations.botTarget.anyChannelPlaceholder', 'Name of a channel or group')
                : t('automations.botTarget.channelPlaceholder', '#channel or a Slack link')
              : t(
                  'automations.botTarget.linearIssuePlaceholder',
                  'Issue key (e.g. ENG-123) or a Linear link'
                )
          }
          accessibilityLabel={
            choice === 'channel'
              ? t('automations.botTarget.channelLabel', 'Channel')
              : t('automations.botTarget.linearIssueLabel', 'Linear issue')
          }
          autoCapitalize="none"
          autoCorrect={false}
          editable={!props.disabled}
          onChangeText={(place) =>
            onChange({ ...target, resultsTo: withBotResultsPlace(posted, place) })
          }
        />
      ) : null}
    </>
  )
}
