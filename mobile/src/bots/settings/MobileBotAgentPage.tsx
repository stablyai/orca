// Agent and model: the agents this bot's computer can run; switching asks first
// because it changes the bot's Home Chat and default agent for new work.
import { useState, type ReactNode } from 'react'
import { Text, View } from 'react-native'
import { RotateCcw } from 'lucide-react-native'
import { isBotAgent, type BotAgent } from '../../../../src/shared/bot-types'
import {
  botLaunchFromChoices,
  botLaunchWithPicks,
  type BotLaunch
} from '../../../../src/shared/bots/chats/bot-launch'
import {
  displayedEffortLevel,
  effortSliderLevels,
  effortWithLevel,
  effortWithUltracode,
  isUltracodeEffort
} from '../../../../src/shared/native-chat/input/session-options/native-chat-effort-levels'
import { modelPickerSections } from '../../../../src/shared/agent-session/options/model-catalog/legacy-agent-models'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { ConfirmContent } from '../../components/sheets/ConfirmModal'
import { ListGroup, ListRow } from '../../components/list/ListGroup'
import {
  CheckRow,
  ChoiceRows,
  DrillRow,
  SwitchRow
} from '../../host-screen/workspace-options/workspace-option-rows'
import { useBackClaim } from '../../navigation/use-back-claim'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { SettingsSection } from '../../settings/settings-screen-frame'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { MobileAgentIcon } from '../../components/icons/MobileAgentIcon'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { SheetBot } from '../core/bot-sheet-operations'
import { botAgentLabel } from '../core/mobile-bot-sheet-copy'
import { useNewBotAgentChoices } from '../create/MobileNewBotPickers'
import { useBotModelChoices } from './use-bot-model-choices'
import { PushLevels } from '../../components/bottom-drawer/BottomDrawer'

export function MobileBotAgentPage(props: {
  bot: SheetBot
  client: RpcClient | null
  disabled: boolean
  online: boolean
  banner: ReactNode
  onBack: { label: string; onPress: () => void }
  /** Saves the new agent; its old launch belongs to the old agent, so it goes too. */
  onSwitch: (agent: BotAgent) => Promise<void>
  /** Saves its model and options; null goes back to the chat defaults. */
  onLaunch: (launch: BotLaunch | null) => void
}) {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const { bot } = props
  const read = useNewBotAgentChoices(props.client)
  // The host's `agents` also has ones it would install first; as on desktop, those show only when none is ready.
  const ready = read?.agents.filter((agent) => read.unavailable?.[agent] === undefined)
  const choices = ready?.length ? ready : (read?.agents ?? null)
  const [switching, setSwitching] = useState<BotAgent | null>(null)
  const [picking, setPicking] = useState<'model' | 'effort' | null>(null)
  const [legacyToggled, setLegacyToggled] = useState<boolean | null>(null)
  const modelChoices = useBotModelChoices(props.client, props.online, bot)
  const closePicking = () => {
    setPicking(null)
    setLegacyToggled(null)
  }
  useBackClaim(
    picking || switching
      ? () => {
          closePicking()
          setSwitching(null)
          return true
        }
      : null
  )
  const { model, modelId, effort } = modelChoices ?? {}
  const effortChoices = effort?.option.kind.choices ?? []
  const effortLevels = effortSliderLevels(effortChoices)
  // Where Ultracode keeps the level it is a switch beside the levels, not one of them.
  const besideLevels = effortLevels.ultracodeKeepsLevel
  const levelChoices = besideLevels ? effortLevels.stops : effortChoices
  const level = besideLevels
    ? displayedEffortLevel(
        effortLevels.stops,
        effort?.value,
        effort?.option.kind.defaultValue || undefined
      )
    : effort?.value
  const selectedModelId = model?.id ?? modelId ?? ''
  const currentModelIsLegacy = Boolean(
    modelChoices?.models.some((choice) => choice.id === selectedModelId && choice.isLegacy)
  )
  const legacyExpanded = legacyToggled ?? currentModelIsLegacy
  const pick = (optionId: 'model' | 'effort', value: string) => {
    closePicking()
    const pickedModel = optionId === 'model' ? value : modelId
    // With no model known, an effort is kept on its own rather than adopting a model.
    const launch = pickedModel
      ? botLaunchWithPicks(bot.agent, bot.launch, [{ modelId: pickedModel, optionId, value }])
      : botLaunchFromChoices({ options: { ...bot.launch?.options, [optionId]: value } })
    if (launch && JSON.stringify(launch) !== JSON.stringify(bot.launch)) {
      props.onLaunch(launch)
    }
  }
  // A model or effort list slides in over the agent's page.
  const levelNode = (): ReactNode => {
    if (picking && modelChoices) {
      return (
        <>
          <SheetHeader
            title={
              picking === 'model'
                ? t('bots.settings.model', 'Model')
                : t('bots.settings.effort', 'Effort')
            }
            onBack={{
              label: t('bots.settings.backToAgent', 'Back to Agent and model'),
              onPress: closePicking
            }}
          />
          {props.banner}
          {picking === 'model' ? (
            (() => {
              const sections = modelPickerSections({
                models: modelChoices.models,
                current: selectedModelId || undefined,
                expanded: legacyExpanded
              })
              const renderModel = (choice: (typeof sections.rows)[number]) => (
                <CheckRow
                  key={choice.id}
                  label={choice.label}
                  detail={choice.description}
                  radio
                  checked={choice.id === selectedModelId}
                  disabled={props.disabled}
                  onPress={() => pick('model', choice.id)}
                />
              )
              return (
                <ListGroup>
                  {sections.rows.map(renderModel)}
                  {(sections.legacy?.rows ?? []).map(renderModel)}
                  {sections.legacy ? (
                    <ListRow
                      key="more-models"
                      title={
                        legacyExpanded
                          ? t('chat.sessionOptionRows.fewerModels', 'Fewer models')
                          : t('chat.sessionOptionRows.moreModels', 'More models')
                      }
                      onPress={() => setLegacyToggled(!legacyExpanded)}
                    />
                  ) : null}
                </ListGroup>
              )
            })()
          ) : effort ? (
            <ChoiceRows
              choices={levelChoices.map((choice) => ({
                id: choice.value,
                label: choice.label
              }))}
              selected={level ?? ''}
              disabled={props.disabled}
              onSelect={(value) =>
                pick('effort', effortWithLevel(effortLevels, effort.value, value))
              }
            />
          ) : null}
        </>
      )
    }
    if (switching) {
      const agent = botAgentLabel(switching)
      return (
        <ConfirmContent
          title={t('bots.agentSwitch.title', 'Switch {{name}} to {{agent}}?', {
            name: bot.name,
            agent
          })}
          details={<AgentSwitchDetails agent={switching} />}
          confirmLabel={t('bots.agentSwitch.action', 'Switch to {{agent}}', { agent })}
          onCancel={() => setSwitching(null)}
          onConfirm={() => void props.onSwitch(switching)}
        />
      )
    }
    // The current agent stays listed while the computer answers, and if it no longer offers it.
    const current = isBotAgent(bot.agent) ? [bot.agent] : []
    const agents: readonly BotAgent[] =
      choices && current.every((agent) => choices.includes(agent))
        ? choices
        : [...current, ...(choices ?? []).filter((agent) => agent !== bot.agent)]
    return (
      <>
        <SheetHeader
          title={t('bots.settings.agentAndModel', 'Agent and model')}
          onBack={props.onBack}
        />
        {props.banner}
        <SettingsSection title={t('bots.settings.agent', 'Agent')} first radioGroup>
          {agents.map((agent) => (
            <CheckRow
              key={agent}
              label={botAgentLabel(agent)}
              radio
              checked={agent === bot.agent}
              disabled={props.disabled}
              onPress={() => {
                if (agent !== bot.agent) {
                  setSwitching(agent)
                }
              }}
            />
          ))}
        </SettingsSection>
        {modelChoices && modelChoices.models.length > 0 ? (
          <SettingsSection
            title={botAgentLabel(bot.agent)}
            footer={
              bot.launch
                ? undefined
                : t('bots.settings.usingChatDefault', 'Using your chat default.')
            }
          >
            <DrillRow
              label={t('bots.settings.model', 'Model')}
              value={model?.label ?? modelId ?? t('bots.settings.modelDefault', 'Default')}
              disabled={props.disabled}
              onPress={() => setPicking('model')}
            />
            {effort ? (
              <DrillRow
                label={t('bots.settings.effort', 'Effort')}
                value={
                  levelChoices.find((choice) => choice.value === level)?.label ??
                  level ??
                  t('bots.settings.modelDefault', 'Default')
                }
                disabled={props.disabled}
                onPress={() => setPicking('effort')}
              />
            ) : null}
            {effort && besideLevels ? (
              <SwitchRow
                label={t('chat.sessionOptionCopy.ultracode', 'Ultracode')}
                value={isUltracodeEffort(effort.value)}
                disabled={props.disabled}
                onChange={(on) => {
                  const next = effortWithUltracode(effortLevels, effort.chosen, on)
                  if (next) {
                    pick('effort', next)
                  }
                }}
              />
            ) : null}
          </SettingsSection>
        ) : null}
        {bot.launch ? (
          <SettingsSection>
            <ListRow
              leading={<RotateCcw size={18} color={colors.textPrimary} />}
              title={t('bots.settings.useChatDefaults', 'Use chat defaults')}
              disabled={props.disabled}
              onPress={() => props.onLaunch(null)}
            />
          </SettingsSection>
        ) : null}
      </>
    )
  }
  return (
    <PushLevels
      level={picking && modelChoices ? picking : 'agent'}
      depth={picking && modelChoices ? 1 : 0}
    >
      {levelNode()}
    </PushLevels>
  )
}

// Stands in for the agent so its mark can sit beside its name.
const AGENT_SLOT = '\uFFFC'

function AgentSwitchDetails({ agent }: { agent: BotAgent }) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const label = botAgentLabel(agent)
  const [before, after] = t(
    'bots.agentSwitch.homeChatContinuesOn',
    'Home Chat continues on {{agent}}',
    { agent: AGENT_SLOT }
  ).split(AGENT_SLOT)
  const bullet = (content: ReactNode) => (
    <View style={styles.item}>
      <View style={styles.dot} />
      <Text style={styles.itemText}>{content}</Text>
    </View>
  )
  return (
    <View style={styles.groups}>
      <View>
        <Text style={styles.label}>{t('bots.agentSwitch.changesHeading', 'Changes')}</Text>
        {bullet(
          <>
            {after === undefined ? `${before} ` : before}
            <View style={styles.mark}>
              <MobileAgentIcon agentId={agent} size={14} />
            </View>
            {/* Word joiner: the mark never wraps away from the name. */}
            {`\u2060${label}`}
            {after}
          </>
        )}
        {bullet(
          t('bots.agentSwitch.newChatsUse', 'New chats and automations use {{agent}}', {
            agent: label
          })
        )}
        {bullet(t('bots.agentSwitch.groupsSwitchToo', 'Groups switch too'))}
      </View>
      <View>
        <Text style={styles.label}>{t('bots.agentSwitch.staysSameHeading', 'Stays the same')}</Text>
        {bullet(t('bots.agentSwitch.keptItems', 'Home Chat history, memory, skills and tools'))}
        {bullet(t('bots.agentSwitch.otherChatsKeep', 'Other chats keep their agent'))}
      </View>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  // On the title's edge, like the message it replaces.
  groups: { paddingHorizontal: spacing.lg, marginTop: spacing.md, gap: spacing.md },
  label: { ...type.navSubtitle, color: colors.textMuted },
  item: { flexDirection: 'row', alignItems: 'flex-start', marginTop: spacing.xs },
  dot: {
    width: 4,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.textMuted,
    marginTop: 8,
    marginLeft: spacing.xxs,
    marginRight: spacing.sm
  },
  itemText: { ...type.footnote, color: colors.textPrimary, flexShrink: 1 },
  mark: { paddingRight: spacing.xs, transform: [{ translateY: 2 }] }
}))
