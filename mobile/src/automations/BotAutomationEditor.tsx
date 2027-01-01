// An agent's automation, edited as on the desktop: its name and prompt, the agent it runs as, When,
// its events (changed by chatting with the agent), where it runs and where its results go.
import { translate } from '../i18n/mobile-i18n'
import { useEffect, useRef, useState } from 'react'
import { Text, View } from 'react-native'
import { Zap } from 'lucide-react-native'
import type { AutomationOwnerPrecondition } from '#shared/automations/ownership/automation-owner-precondition'
import { hostAnswersThreads, type AutomationEventSource } from '#shared/automation-event-triggers'
import {
  botEventsHaveThreads,
  missingBotResultsPlace
} from '#shared/automations/bot-automation-target-edit'
import type { BotAgent } from '#shared/bot-types'
import { LIST_ROW_PADDING, ListGroup, ListRow, SectionHeader } from '../components/list/ListGroup'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import { FieldTextInput } from '../components/composer-input/FieldTextInput'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { durableDraftRowKey } from '../drafts/durable-draft-rows'
import { useBackClaim } from '../navigation/use-back-claim'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { MobileBotAvatar } from '../bots/avatars/MobileBotAvatar'
import { mobileBotAvatarSource } from '../bots/host-bot-row-facts'
import { pairedHostIdOfBotsKey } from '../bots/core/host-bots-read'
import type { PhoneBot } from '../bots/core/host-bots-operations'
import { eventLine } from '../bots/core/mobile-bot-sheet-copy'
import { readBotAgentChoices } from '../bots/create/new-bot-host-reads'
import type { MobileAutomation } from './automation-reply-schema'
import { automationShowRead, automationUpdateWrite } from './automation-operations'
import { automationErrorMessage } from './automation-error'
import { automationStylesSheet } from './automation-styles'
import {
  botAutomationChanged,
  botAutomationDraft,
  botAutomationUpdates,
  type BotAutomationDraft
} from './bot-automation-edit-draft'
import { BotAutomationRunsOnRows } from './BotAutomationRunsOnRows'
import {
  replacesOtherText,
  textStarts,
  useTextStarts,
  type AutomationTextField
} from './automation-text-starts'
import {
  forgetBotAutomationText,
  keepBotAutomationText,
  keptBotAutomationText,
  loadBotAutomationText,
  runningBotAutomationSave,
  startBotAutomationSave
} from './bot-automation-kept-text'
import { BotAutomationTargetRows } from './BotAutomationTargetRows'
import { BotAutomationWhenRows } from './BotAutomationWhenRows'
import type { PresentAutomationSheet } from './AutomationSheets'
import { useAutomationLeaveGuard, type AutomationLeaveSlot } from './AutomationEditorNavigation'

type Trigger = { id: string; source: AutomationEventSource; event?: string }

function savedTriggers(automation: MobileAutomation): Trigger[] {
  const on: unknown = automation.on
  return Array.isArray(on)
    ? on.filter(
        (trigger): trigger is Trigger =>
          typeof trigger === 'object' &&
          trigger !== null &&
          'source' in trigger &&
          typeof trigger.source === 'string' &&
          'id' in trigger &&
          typeof trigger.id === 'string'
      )
    : []
}

export function BotAutomationEditor(props: {
  client: RpcClient | null
  /** Its host's `hostBotsKey`. */
  hostKey: string
  automationId: string
  expectedOwner?: AutomationOwnerPrecondition
  /** The agents it can run as, its own first once found; its own is null when it was deleted. */
  bots: readonly PhoneBot[]
  /** The agent's computer's Orca Cloud answers events in their own thread. */
  threadReplies: boolean
  online: boolean
  onBack: () => void
  onSaved: (automation: MobileAutomation) => void
  /** Drafts a message in the chat of the agent that owns it; null where that chat isn't open. */
  onAskInChat: ((draft: string) => void) | null
  present: PresentAutomationSheet
  /** Filled while open, so the page's tab and host switches ask before dropping its edits. */
  leaveGuard?: AutomationLeaveSlot
  /** In a sheet of its own: Cancel instead of Back, told while edits or a save are pending, and
   *  showing the automation as it was listed until it is read. */
  sheet?: {
    listed: MobileAutomation
    onPending: (pending: 'edits' | 'save' | null) => void
  }
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const automationStyles = useThemedStyles(automationStylesSheet)
  const t = useMobileTranslation()
  const [saved, setSaved] = useState<MobileAutomation | null>(null)
  // As last read, where `saved` stays what the edits are measured from.
  const [stored, setStored] = useState<MobileAutomation | null>(null)
  const [draft, setDraft] = useState<BotAutomationDraft | null>(null)
  const [starts, setStarts] = useTextStarts(draft, stored)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [agents, setAgents] = useState<BotAgent[] | null>(null)
  const [reload, setReload] = useState(0)
  // False once it closes, sliding away included: a late save must not move the page, nor Back ask again.
  const open = useRef(true)
  useEffect(
    () => () => {
      open.current = false
    },
    []
  )
  const { client, automationId, expectedOwner } = props
  const textKey = durableDraftRowKey(
    pairedHostIdOfBotsKey(props.hostKey) ?? '',
    'botAutomation',
    '',
    `${props.hostKey}:${automationId}`
  )

  useEffect(() => {
    if (!client) {
      return
    }
    const reading = new AbortController()
    void runningBotAutomationSave(textKey)
      .then(() =>
        Promise.all([
          automationShowRead.request(client, {
            id: automationId,
            ...(expectedOwner ? { expectedOwner } : {})
          }),
          loadBotAutomationText(textKey)
        ])
      )
      .then(([reply]) => {
        if (!reading.signal.aborted) {
          const { automation } = automationShowRead.interpret(reply)
          // A new connection re-reads it; the edits and the record they are measured from both stay,
          // so a save sends only what was edited here.
          setSaved((current) => current ?? automation)
          setStored(automation)
          const kept = keptBotAutomationText(textKey, automation)
          setDraft((current) => current ?? { ...botAutomationDraft(automation), ...kept.typed })
          setStarts((current) => ({ ...kept.starts, ...current }))
          setError(null)
        }
      })
      .catch((failure: unknown) => {
        if (!reading.signal.aborted) {
          setError(automationErrorMessage(failure, translate))
        }
      })
    void readBotAgentChoices(client, reading.signal).then(
      (choices) => {
        if (!reading.signal.aborted) {
          setAgents(choices)
        }
      },
      () => undefined
    )
    return () => reading.abort()
  }, [client, automationId, expectedOwner, textKey, reload])

  const listed = error ? undefined : props.sheet?.listed
  const record = saved ?? listed
  const form = draft ?? (listed && botAutomationDraft(listed))
  const target = form?.target ?? null
  const bot = target ? (props.bots.find((entry) => entry.id === target.botId) ?? null) : null
  const events = record ? savedTriggers(record) : []
  const changed = saved !== null && draft !== null && botAutomationChanged(saved, draft)
  const disabled = busy || !props.online || !draft
  const onPending = props.sheet?.onPending
  useEffect(() => {
    onPending?.(busy ? 'save' : changed ? 'edits' : null)
  }, [changed, busy, onPending])
  const askInChat = props.onAskInChat
  const guard = useAutomationLeaveGuard(changed, props.leaveGuard, props.present, () =>
    forgetBotAutomationText(textKey)
  )
  const leave = (then: () => void) => {
    // Stays until a save answers, so its failure is seen.
    if (!busy && open.current) {
      guard(then)
    }
  }
  const back = () =>
    leave(() => {
      open.current = false
      props.onBack()
    })
  // Claimed once there is something to lose, so it is newer than its page's own Back; a sheet holds Back itself.
  useBackClaim(
    !props.sheet && (changed || busy)
      ? () => {
          back()
          return true
        }
      : null
  )

  const change = (patch: Partial<BotAutomationDraft>) => {
    setDraft((current) => (current ? { ...current, ...patch } : current))
    if (saved && stored && draft) {
      keepBotAutomationText(
        textKey,
        saved,
        patch,
        textStarts({ ...draft, ...patch }, stored, starts)
      )
    }
    setError(null)
  }

  const changedElsewhere = (field: AutomationTextField) =>
    saved && stored && draft && replacesOtherText(field, draft, saved, stored, starts) ? (
      <ChangedSinceTyped
        disabled={disabled}
        onUseStored={() => {
          const text = { [field]: stored[field] }
          setSaved((current) => current && { ...current, ...text })
          setDraft((current) => current && { ...current, ...text })
          keepBotAutomationText(textKey, stored, text, {})
          setError(null)
        }}
      />
    ) : null

  const save = async () => {
    if (!client || !saved || !draft) {
      return
    }
    if (!draft.prompt.trim()) {
      setError(t('automations.botTarget.promptMissing', 'Enter what it should do.'))
      return
    }
    const missing = draft.target ? missingBotResultsPlace(draft.target) : null
    if (missing) {
      setError(
        missing === 'channel'
          ? t('automations.botTarget.channelMissing', 'Enter the channel to send results to.')
          : t(
              'automations.botTarget.linearIssueInvalid',
              'Enter the Linear issue to send results to, like ENG-123.'
            )
      )
      return
    }
    const updates = botAutomationUpdates(saved, draft, Date.now())
    setBusy(true)
    const saveEnded = startBotAutomationSave(textKey)
    try {
      const { automation } = automationUpdateWrite.interpret(
        await automationUpdateWrite.request(
          client,
          {
            id: saved.id,
            updates,
            ...(expectedOwner ? { expectedOwner } : {})
          },
          { failWhenDisconnected: true }
        )
      )
      forgetBotAutomationText(textKey, updates)
      if (open.current) {
        open.current = false
        props.onSaved(automation)
      }
    } catch (failure) {
      setError(automationErrorMessage(failure, translate))
    } finally {
      saveEnded()
      setBusy(false)
    }
  }

  const header = (
    <SheetHeader
      title={t('automations.mobile.editAutomation', 'Edit automation')}
      subtitle={bot?.name}
      {...(props.sheet
        ? {
            leading: {
              label: t('automations.mobile.cancel', 'Cancel'),
              symbol: 'close',
              onPress: back,
              disabled: busy
            }
          }
        : {
            onBack: {
              label: t('automations.mobile.back', 'Back'),
              onPress: back,
              disabled: busy
            }
          })}
      trailing={{
        label: t('common.save', 'Save'),
        symbol: 'check',
        onPress: () => void save(),
        disabled: disabled || !changed || !draft?.name.trim(),
        busy
      }}
    />
  )

  if (!form || !record) {
    return (
      <View>
        {header}
        <View style={styles.content}>
          {error ? (
            <>
              <Text accessibilityRole="alert" style={automationStyles.error}>
                {error}
              </Text>
              <ListGroup>
                <ListRow
                  title={t('automations.mobile.refresh', 'Refresh')}
                  onPress={() => setReload((value) => value + 1)}
                />
              </ListGroup>
            </>
          ) : (
            <Text style={automationStyles.meta}>{t('automations.mobile.loading', 'Loading…')}</Text>
          )}
        </View>
      </View>
    )
  }

  const botLabel = (name: string) => t('automations.botTarget.option', 'Bot · {{name}}', { name })
  const pickBot = () =>
    props.present({
      kind: 'picker',
      title: t('automations.botTarget.fieldLabel', 'Bot or project'),
      options: props.bots.map((entry) => ({
        value: entry.id,
        label: botLabel(entry.name),
        renderIcon: () => <MobileBotAvatar avatar={mobileBotAvatarSource(entry)} size={24} />
      })),
      selected: target?.botId ?? '',
      onSelect: (botId) => {
        if (target && botId !== target.botId) {
          // Another agent brings its own agent and chats, so only where results go carries over.
          change({
            target: {
              botId,
              runsIn: target.runsIn,
              resultsTo: target.resultsTo,
              ...(target.letBotReact ? { letBotReact: true } : {})
            }
          })
        }
      }
    })
  const botRow = (
    <ListRow
      title={t('automations.botTarget.fieldLabel', 'Bot or project')}
      subtitle={bot ? bot.name : t('automations.botTarget.deletedBot', 'Deleted bot')}
      subtitleLines={1}
      accessibilityLabel={`${t('automations.botTarget.fieldLabel', 'Bot or project')}, ${
        bot ? bot.name : t('automations.botTarget.deletedBot', 'Deleted bot')
      }`}
      subtitleIcon={
        bot ? <MobileBotAvatar avatar={mobileBotAvatarSource(bot)} size={16} /> : undefined
      }
      // A saved automation moves only to another agent, never to a project.
      picker={bot !== null && props.bots.length > 1}
      onPress={bot !== null && props.bots.length > 1 && !disabled ? pickBot : undefined}
    />
  )
  return (
    <View>
      {header}
      <View style={styles.content}>
        {error ? (
          <Text accessibilityRole="alert" style={automationStyles.error}>
            {error}
          </Text>
        ) : null}
        <SectionHeader title={t('automations.mobile.name', 'Name')} first />
        <FieldTextInput
          style={automationStyles.input}
          value={form.name}
          onChangeText={(name) => change({ name })}
          editable={!disabled}
          accessibilityLabel={t('automations.mobile.name', 'Name')}
        />
        {changedElsewhere('name')}
        <SectionHeader title={t('automations.botTarget.prompt', 'What should it do?')} />
        <FieldTextInput
          style={[automationStyles.input, automationStyles.multiline]}
          value={form.prompt}
          onChangeText={(prompt) => change({ prompt })}
          multiline
          editable={!disabled}
          accessibilityLabel={t('automations.botTarget.prompt', 'What should it do?')}
        />
        {changedElsewhere('prompt')}
        <SectionHeader title={t('automations.botTarget.when', 'When')} />
        <BotAutomationWhenRows
          draft={form}
          hasEvents={events.length > 0}
          once={record.once !== undefined}
          change={change}
          present={props.present}
          disabled={disabled}
          onSetUpEvents={
            askInChat
              ? () =>
                  leave(() =>
                    askInChat(
                      t(
                        'automations.botEvents.addDraft',
                        'Change the automation “{{name}}” so it also runs when ',
                        { name: record.name }
                      )
                    )
                  )
              : null
          }
        />
        {events.length > 0 ? (
          <>
            <SectionHeader title={t('automations.botEvents.label', 'Events')} />
            <ListGroup>
              {[
                ...events.map((trigger) => (
                  <ListRow
                    key={trigger.id}
                    title={eventLine(trigger, t)}
                    wrapTitle
                    leading={<Zap size={17} color={colors.statusAmber} strokeWidth={1.8} />}
                  />
                )),
                ...(askInChat
                  ? [
                      <ListRow
                        key="edit-in-chat"
                        title={t('automations.botEvents.editInChat', 'Edit in chat')}
                        accent
                        disabled={busy}
                        onPress={() =>
                          leave(() =>
                            askInChat(
                              t(
                                'automations.botEvents.editDraft',
                                'Change the automation “{{name}}”: ',
                                { name: record.name }
                              )
                            )
                          )
                        }
                      />
                    ]
                  : [])
              ]}
            </ListGroup>
          </>
        ) : null}
        {target && bot ? (
          <BotAutomationTargetRows
            client={client}
            target={target}
            bot={bot}
            botRow={botRow}
            agents={agents}
            threadReplies={props.threadReplies || hostAnswersThreads(events)}
            hasEventThread={botEventsHaveThreads(form.eventsOnly, events)}
            present={props.present}
            disabled={disabled}
            onChange={(next) => change({ target: next })}
          />
        ) : (
          <>
            <SectionHeader title={t('automations.botTarget.runs', 'Runs')} />
            <ListGroup>{botRow}</ListGroup>
          </>
        )}
        <BotAutomationRunsOnRows
          {...{ client, disabled }}
          value={form.runsOn}
          botRunsOn={bot?.runsOn ?? null}
          inChat={target?.runsIn === 'chat'}
          present={props.present}
          onChange={(runsOn) => change({ runsOn })}
        />
      </View>
    </View>
  )
}

/** Shown under typed text whose stored copy is no longer the one it started from. */
function ChangedSinceTyped(props: { disabled: boolean; onUseStored: () => void }) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const automationStyles = useThemedStyles(automationStylesSheet)
  return (
    <>
      <Text accessibilityLiveRegion="polite" style={[automationStyles.meta, styles.changed]}>
        {t(
          'automations.botTarget.changedSinceTyped',
          'The saved text has changed since you typed this. Saving replaces it.'
        )}
      </Text>
      <ListGroup>
        <ListRow
          title={t('automations.botTarget.useStoredText', 'Use the saved text')}
          accent
          disabled={props.disabled}
          onPress={props.onUseStored}
        />
      </ListGroup>
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  content: { gap: spacing.sm, paddingBottom: spacing.xl },
  changed: { color: colors.statusAmberText, paddingHorizontal: LIST_ROW_PADDING }
}))
