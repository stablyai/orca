// An agent's automation, edited as on the desktop: its name and prompt, the agent it runs as, When,
// its events (changed by chatting with the agent), where it runs and where its results go.
import { translate } from '../i18n/mobile-i18n'
import { useEffect, useRef, useState } from 'react'
import { Zap } from 'lucide-react-native'
import type { AutomationOwnerPrecondition } from '../../../src/shared/automations/ownership/automation-owner-precondition'
import type { AutomationEventSource } from '../../../src/shared/automation-event-triggers'
import {
  botEventsHaveThreads,
  missingBotResultsPlace
} from '../../../src/shared/automations/bot-automation-target-edit'
import type { BotAgent } from '../../../src/shared/bot-types'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { ListRow } from '../ui/components/ListRow'
import { SheetForm } from '../ui/components/sheet-form'
import { TextArea, TextField } from '../ui/components/TextField'
import { View } from '../ui/primitives'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { MobileBotAvatar } from '../bots/MobileBotAvatar'
import { mobileBotAvatarSource } from '../bots/host-bot-row-facts'
import type { PhoneBot } from '../bots/host-bots-operations'
import { eventLabel } from '../bots/mobile-bot-sheet-copy'
import { readBotAgentChoices } from '../bots/new-bot-host-reads'
import type { MobileAutomation } from './automation-reply-schema'
import { automationShowRead, automationUpdateWrite } from './automation-operations'
import { automationErrorMessage } from './automation-error'
import {
  AutomationFormGroup,
  AutomationFormSection,
  AutomationNote,
  AutomationSelectField
} from './AutomationControls'
import { AutomationRow } from './AutomationRow'
import {
  botAutomationChanged,
  botAutomationDraft,
  botAutomationUpdates,
  type BotAutomationDraft
} from './bot-automation-edit-draft'
import { BotAutomationTargetRows } from './BotAutomationTargetRows'
import { BotAutomationWhenRows } from './BotAutomationWhenRows'
import type { PresentAutomationSheet } from './AutomationSheets'
import type { AutomationLeaveSlot } from './AutomationEditorNavigation'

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
  /** In a sheet of its own: Cancel instead of Back, and told while edits or a save are pending. */
  sheet?: { onChanged: (changed: boolean) => void }
}) {
  const t = useMobileTranslation()
  const [saved, setSaved] = useState<MobileAutomation | null>(null)
  const [draft, setDraft] = useState<BotAutomationDraft | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [agents, setAgents] = useState<BotAgent[] | null>(null)
  const [reload, setReload] = useState(0)
  // A save that lands after the editor closed must not move the page it left.
  const open = useRef(true)
  useEffect(
    () => () => {
      open.current = false
    },
    []
  )
  const { client, automationId, expectedOwner } = props

  useEffect(() => {
    if (!client) {
      return
    }
    let active = true
    void automationShowRead
      .request(client, { id: automationId, ...(expectedOwner ? { expectedOwner } : {}) })
      .then((reply) => {
        if (active) {
          const { automation } = automationShowRead.interpret(reply)
          // A new connection re-reads it; the edits and the record they are measured from both stay,
          // so a save sends only what was edited here.
          setSaved((current) => current ?? automation)
          setDraft((current) => current ?? botAutomationDraft(automation))
          setError(null)
        }
      })
      .catch((failure: unknown) => {
        if (active) {
          setError(automationErrorMessage(failure, translate))
        }
      })
    void readBotAgentChoices(client).then((choices) => active && setAgents(choices))
    return () => {
      active = false
    }
  }, [client, automationId, expectedOwner, reload])

  const target = draft?.target ?? null
  const bot = target ? (props.bots.find((entry) => entry.id === target.botId) ?? null) : null
  const events = saved ? savedTriggers(saved) : []
  const changed = saved !== null && draft !== null && botAutomationChanged(saved, draft)
  const disabled = busy || !props.online || !draft
  const onChanged = props.sheet?.onChanged
  useEffect(() => {
    onChanged?.(changed || busy)
  }, [changed, busy, onChanged])
  const askInChat = props.onAskInChat
  const leave = (then: () => void) =>
    changed
      ? props.present({
          kind: 'confirm',
          title: t('automations.mobile.discardChangesTitle', 'Discard changes?'),
          message: t(
            'automations.mobile.discardChangesMessage',
            'Unsaved edits to this automation will be lost.'
          ),
          confirmLabel: t('automations.mobile.discard', 'Discard'),
          cancelLabel: t('automations.mobile.keepEditing', 'Keep editing'),
          destructive: true,
          onConfirm: then
        })
      : then()
  useEffect(() => {
    const slot = props.leaveGuard
    if (!slot) {
      return
    }
    slot.current = leave
    return () => {
      slot.current = null
    }
  })

  const change = (patch: Partial<BotAutomationDraft>) => {
    setDraft((current) => (current ? { ...current, ...patch } : current))
    setError(null)
  }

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
    setBusy(true)
    try {
      const { automation } = automationUpdateWrite.interpret(
        await automationUpdateWrite.request(
          client,
          {
            id: saved.id,
            updates: botAutomationUpdates(saved, draft, Date.now()),
            ...(expectedOwner ? { expectedOwner } : {})
          },
          { failWhenDisconnected: true }
        )
      )
      if (open.current) {
        props.onSaved(automation)
      }
    } catch (failure) {
      setError(automationErrorMessage(failure, translate))
    } finally {
      setBusy(false)
    }
  }

  // The old header: Paper's form header has no subtitle (the agent), busy Save or back chevron.
  const header = (
    <SheetHeader
      title={t('automations.mobile.editAutomation', 'Edit automation')}
      subtitle={bot?.name}
      {...(props.sheet
        ? {
            leading: {
              label: t('automations.mobile.cancel', 'Cancel'),
              onPress: () => leave(props.onBack),
              disabled: busy
            }
          }
        : {
            onBack: {
              label: t('automations.mobile.back', 'Back'),
              onPress: () => leave(props.onBack)
            }
          })}
      trailing={{
        label: t('common.save', 'Save'),
        onPress: () => void save(),
        disabled: disabled || !changed || !draft?.name.trim(),
        busy
      }}
    />
  )

  if (!draft || !saved) {
    return (
      <View className="pb-6">
        {header}
        <SheetForm>
          {error ? (
            <>
              <AutomationNote error className="">
                {error}
              </AutomationNote>
              <AutomationFormGroup>
                <ListRow
                  title={t('automations.mobile.refresh', 'Refresh')}
                  onPress={() => setReload((value) => value + 1)}
                />
              </AutomationFormGroup>
            </>
          ) : (
            <AutomationNote className="">
              {t('automations.mobile.loading', 'Loading…')}
            </AutomationNote>
          )}
        </SheetForm>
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
  // A saved automation moves only to another agent, never to a project.
  const canPickBot = bot !== null && props.bots.length > 1
  const botRow = (
    <AutomationSelectField
      label={t('automations.botTarget.fieldLabel', 'Bot or project')}
      value={bot ? bot.name : t('automations.botTarget.deletedBot', 'Deleted bot')}
      leading={bot ? <MobileBotAvatar avatar={mobileBotAvatarSource(bot)} size={20} /> : undefined}
      disabled={canPickBot && disabled}
      onPress={canPickBot ? pickBot : undefined}
    />
  )
  return (
    <View className="pb-6">
      {header}
      <SheetForm>
        {error ? (
          <AutomationNote error className="">
            {error}
          </AutomationNote>
        ) : null}
        <TextField
          label={t('automations.mobile.name', 'Name')}
          value={draft.name}
          onChangeText={(name) => change({ name })}
          disabled={disabled}
        />
        <TextArea
          label={t('automations.botTarget.prompt', 'What should it do?')}
          value={draft.prompt}
          onChangeText={(prompt) => change({ prompt })}
          disabled={disabled}
        />
        <AutomationFormSection header={t('automations.botTarget.when', 'When')}>
          <BotAutomationWhenRows
            draft={draft}
            hasEvents={events.length > 0}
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
                          { name: saved.name }
                        )
                      )
                    )
                : null
            }
          />
        </AutomationFormSection>
        {events.length > 0 ? (
          <AutomationFormSection header={t('automations.botEvents.label', 'Events')}>
            <AutomationFormGroup>
              {[
                ...events.map((trigger) => (
                  <AutomationRow
                    key={trigger.id}
                    title={eventLabel(trigger, t)}
                    wrapTitle
                    leading={{ kind: 'icon', icon: Zap }}
                  />
                )),
                ...(askInChat
                  ? [
                      <ListRow
                        key="edit-in-chat"
                        title={t('automations.botEvents.editInChat', 'Edit in chat')}
                        tone="action"
                        onPress={() =>
                          leave(() =>
                            askInChat(
                              t(
                                'automations.botEvents.editDraft',
                                'Change the automation “{{name}}”: ',
                                { name: saved.name }
                              )
                            )
                          )
                        }
                      />
                    ]
                  : [])
              ]}
            </AutomationFormGroup>
          </AutomationFormSection>
        ) : null}
        {target && bot ? (
          <BotAutomationTargetRows
            target={target}
            bot={bot}
            botRow={botRow}
            agents={agents}
            threadReplies={props.threadReplies}
            hasEventThread={botEventsHaveThreads(draft.eventsOnly, events)}
            present={props.present}
            disabled={disabled}
            onChange={(next) => change({ target: next })}
          />
        ) : (
          <AutomationFormSection header={t('automations.botTarget.runs', 'Runs')}>
            {botRow}
          </AutomationFormSection>
        )}
      </SheetForm>
    </View>
  )
}
