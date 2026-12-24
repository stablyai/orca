import { useState, type ReactNode } from 'react'
import {
  botLookAround,
  LOOK_AROUND_AGENTS,
  LOOK_AROUND_EVERY_CHOICES,
  LOOK_AROUND_FOCUS_MAX_LENGTH,
  lookAroundAgentChoice,
  lookAroundAgentChoices,
  lookAroundAgentPatch,
  lookAroundRuns,
  type BotLookAroundPatch,
  type BotUpNext,
  type LookAroundAgentChoice
} from '../../../src/shared/bots/bot-look-around'
import { botLaunchFromChoices, botLaunchWithPicks } from '../../../src/shared/bots/bot-launch'
import { modelPickerSections } from '../../../src/shared/agent-session/options/model-catalog/legacy-agent-models'
import type { Translate } from '../i18n/mobile-i18n'
import { botAgentLabel } from './mobile-bot-sheet-copy'
import { lookAroundEveryLabel } from '../../../src/shared/bots/bot-look-around-every-label'
import { ListGroup, ListRow } from '../components/list/ListGroup'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import { TextField } from '../components/composer-input/TextField'
import {
  CheckRow,
  ChoiceRows,
  DrillRow,
  SwitchRow
} from '../host-screen/workspace-options/workspace-option-rows'
import { intlLocaleFor } from '../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import { useBackClaim } from '../navigation/use-back-claim'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { SheetBot } from './bot-sheet-operations'
import { lookedWhen } from './bot-up-next-copy'
import { useBotModelChoices } from './use-bot-model-choices'
import { SettingsNote, SettingsSection } from '../settings/settings-screen-frame'

export type LookAroundPage = 'agent' | 'model' | 'effort' | 'every' | 'focus'

/** Saves only the changed field, so quick edits and the bot's own chat edits never undo each other. */
type SaveLookAround = (change: BotLookAroundPatch) => void

function agentChoiceLabel(
  choice: LookAroundAgentChoice,
  botAgent: SheetBot['agent'],
  t: Translate
): string {
  return choice === 'bot'
    ? t('bots.lookAround.botAgent', 'Same as the bot ({{agent}})', {
        agent: botAgentLabel(botAgent)
      })
    : botAgentLabel(choice)
}

function lookAroundEffectiveBot(bot: SheetBot): {
  agent: string
  folderWorkspaceId: string
  launch?: SheetBot['launch']
} {
  const setup = botLookAround(bot).agentSetup
  return setup
    ? { agent: setup.agent, folderWorkspaceId: bot.folderWorkspaceId, launch: setup.launch }
    : { agent: bot.agent, folderWorkspaceId: bot.folderWorkspaceId, launch: bot.launch }
}

/** The desktop's Look around page, for a bot whose host runs looks. */
export function MobileLookAroundSection(props: {
  bot: SheetBot
  client: RpcClient | null
  online: boolean
  upNext: BotUpNext | undefined
  disabled: boolean
  save: SaveLookAround
  onOpen: (page: LookAroundPage) => void
  onLookNow: () => void
}) {
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const setting = botLookAround(props.bot)
  const state = props.upNext?.state
  const lastLookedAt = state?.lastLookedAt
  const runs = lookAroundRuns(props.bot)
  const effective = lookAroundEffectiveBot(props.bot)
  const modelChoices = useBotModelChoices(props.client, props.online && runs, effective)
  const choice = lookAroundAgentChoice(props.bot)
  const effortLabel = modelChoices?.effort?.option.kind.choices.find(
    (item) => item.value === modelChoices.effort?.value
  )?.label
  return (
    <SettingsSection
      first
      footer={
        runs
          ? t('bots.lookAround.footer', 'Read-only. Each look uses your agent plan.')
          : t(
              'bots.lookAround.pickAgent',
              'Look around runs on Claude Code, Codex, Antigravity, Hermes, or Pi. Pick one to turn it on.'
            )
      }
    >
      <SwitchRow
        label={t('bots.lookAround.on', 'Suggest next steps')}
        value={setting.on && runs}
        disabled={props.disabled || !runs}
        onChange={(on) => props.save({ on })}
      />
      <DrillRow
        label={t('bots.lookAround.agent', 'Agent')}
        value={
          runs && choice
            ? agentChoiceLabel(choice, props.bot.agent, t)
            : t('bots.lookAround.agentPlaceholder', 'Choose an agent')
        }
        detail
        disabled={props.disabled}
        onPress={() => props.onOpen('agent')}
      />
      {runs && (modelChoices?.models.length || effective.launch?.model) ? (
        <DrillRow
          label={t('bots.settings.model', 'Model')}
          value={
            modelChoices?.model?.label ??
            effective.launch?.model ??
            t('bots.settings.modelDefault', 'Default')
          }
          detail
          disabled={props.disabled || !modelChoices?.models.length}
          onPress={() => props.onOpen('model')}
        />
      ) : null}
      {runs && modelChoices?.effort ? (
        <DrillRow
          label={t('bots.settings.effort', 'Effort')}
          value={effortLabel ?? modelChoices.effort.value}
          detail
          disabled={props.disabled}
          onPress={() => props.onOpen('effort')}
        />
      ) : null}
      {setting.on && runs
        ? [
            <DrillRow
              key="every"
              label={t('bots.lookAround.every', 'How often')}
              value={lookAroundEveryLabel(setting.every, t)}
              detail
              disabled={props.disabled}
              onPress={() => props.onOpen('every')}
            />,
            <SwitchRow
              key="weekdays"
              label={t('bots.lookAround.weekdaysOnly', 'Weekdays only')}
              value={setting.weekdaysOnly}
              disabled={props.disabled}
              onChange={(weekdaysOnly) => props.save({ weekdaysOnly })}
            />,
            <DrillRow
              key="focus"
              label={t('bots.lookAround.focus', 'Look for')}
              value={setting.focus || t('bots.lookAround.anything', 'Anything waiting on you')}
              detail
              disabled={props.disabled}
              onPress={() => props.onOpen('focus')}
            />,
            <ListRow
              key="last-looked"
              title={t('bots.lookAround.lastLooked', 'Last looked')}
              value={
                lastLookedAt === undefined
                  ? t('bots.lookAround.notYet', 'Not yet')
                  : lookedWhen(lastLookedAt, t, intlLocale)
              }
            />,
            <ListRow
              key="now"
              title={
                state?.running
                  ? t('bots.lookAround.looking', 'Looking…')
                  : t('bots.lookAround.lookNow', 'Look now')
              }
              accent
              disabled={props.disabled || state?.running === true || props.bot.paused}
              onPress={props.onLookNow}
              accessibilityRole="button"
            />
          ]
        : null}
    </SettingsSection>
  )
}

function FocusField(props: {
  focus: string
  onChange: (focus: string) => void
  onDone: () => void
}) {
  const t = useMobileTranslation()
  return (
    <>
      <TextField
        value={props.focus}
        onChangeText={props.onChange}
        maxLength={LOOK_AROUND_FOCUS_MAX_LENGTH}
        placeholder={t(
          'bots.lookAround.focusPlaceholder',
          'PRs waiting on me, questions in #eng, issues due this week'
        )}
        autoFocus
        returnKeyType="done"
        onSubmitEditing={props.onDone}
      />
      <SettingsNote>
        {t(
          'bots.lookAround.focusDetail',
          'Optional. Leave it empty and it looks for anything waiting on you.'
        )}
      </SettingsNote>
    </>
  )
}

/** How often, Agent, Model, Effort or Look for, drilled into from Look around. */
export function MobileLookAroundPage(props: {
  page: LookAroundPage
  bot: SheetBot
  client: RpcClient | null
  online: boolean
  save: SaveLookAround
  onBack: () => void
  /** Offline: the choices and Save are off, and the typed text stays. */
  disabled: boolean
  banner: ReactNode
}) {
  const t = useMobileTranslation()
  useBackClaim(() => {
    props.onBack()
    return true
  })
  const setting = botLookAround(props.bot)
  const runs = lookAroundRuns(props.bot)
  const effective = lookAroundEffectiveBot(props.bot)
  const modelChoices = useBotModelChoices(
    props.client,
    props.online && runs && (props.page === 'model' || props.page === 'effort'),
    effective
  )
  const [legacyToggled, setLegacyToggled] = useState<boolean | null>(null)
  // Compared with the value as the page opened, so an untouched field never undoes a newer edit.
  const [initialFocus] = useState(setting.focus)
  const [focus, setFocus] = useState(initialFocus)
  const saveFocus = () => {
    if (props.disabled) {
      return
    }
    const typed = focus.trim()
    if (typed !== initialFocus) {
      props.save({ focus: typed })
    }
    props.onBack()
  }
  const pickLaunchOption = (optionId: 'model' | 'effort', value: string) => {
    const agent = LOOK_AROUND_AGENTS.find((entry) => entry === effective.agent)
    if (!agent) {
      return
    }
    const pickedModel = optionId === 'model' ? value : modelChoices?.modelId
    const launch = pickedModel
      ? botLaunchWithPicks(agent, effective.launch, [{ modelId: pickedModel, optionId, value }])
      : botLaunchFromChoices({ options: { ...effective.launch?.options, [optionId]: value } })
    props.save({
      agentSetup: {
        agent,
        ...(launch ? { launch } : {})
      }
    })
    props.onBack()
  }
  const title =
    props.page === 'agent'
      ? t('bots.lookAround.agent', 'Agent')
      : props.page === 'model'
        ? t('bots.settings.model', 'Model')
        : props.page === 'effort'
          ? t('bots.settings.effort', 'Effort')
          : props.page === 'every'
            ? t('bots.lookAround.every', 'How often')
            : t('bots.lookAround.focus', 'Look for')
  const selectedModelId = modelChoices?.model?.id ?? modelChoices?.modelId ?? ''
  const currentModelIsLegacy = Boolean(
    modelChoices?.models.some((choice) => choice.id === selectedModelId && choice.isLegacy)
  )
  const legacyExpanded = legacyToggled ?? currentModelIsLegacy
  return (
    <>
      <SheetHeader
        title={title}
        onBack={{
          label: t('bots.lookAround.backToLookAround', 'Back to Look around'),
          onPress: props.onBack
        }}
        {...(props.page === 'focus'
          ? {
              trailing: {
                label: t('bots.lookAround.save', 'Save'),
                onPress: saveFocus,
                disabled: props.disabled
              }
            }
          : {})}
      />
      {props.banner}
      {props.page === 'agent' ? (
        <ChoiceRows<LookAroundAgentChoice | ''>
          choices={lookAroundAgentChoices(props.bot.agent).map((id) => ({
            id,
            label: agentChoiceLabel(id, props.bot.agent, t)
          }))}
          selected={lookAroundAgentChoice(props.bot) ?? ''}
          disabled={props.disabled}
          onSelect={(picked) => {
            if (!picked) {
              return
            }
            props.save({ agentSetup: lookAroundAgentPatch(setting, picked) })
            props.onBack()
          }}
        />
      ) : props.page === 'model' ? (
        modelChoices ? (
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
                onPress={() => pickLaunchOption('model', choice.id)}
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
        ) : null
      ) : props.page === 'effort' ? (
        modelChoices?.effort ? (
          <ChoiceRows
            choices={modelChoices.effort.option.kind.choices.map((choice) => ({
              id: choice.value,
              label: choice.label
            }))}
            selected={modelChoices.effort.value}
            disabled={props.disabled}
            onSelect={(value) => pickLaunchOption('effort', value)}
          />
        ) : null
      ) : props.page === 'every' ? (
        <ChoiceRows
          choices={LOOK_AROUND_EVERY_CHOICES.map((id) => ({
            id,
            label: lookAroundEveryLabel(id, t)
          }))}
          selected={setting.every}
          disabled={props.disabled}
          onSelect={(every) => {
            props.save({ every })
            props.onBack()
          }}
        />
      ) : props.page === 'focus' ? (
        <FocusField focus={focus} onChange={setFocus} onDone={saveFocus} />
      ) : null}
    </>
  )
}
