import { useEffect, useMemo, useRef, useState } from 'react'
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native'
import { ChevronDown, ChevronRight } from 'lucide-react-native'
import { BOTS_ITEM_OWNER_ADD_CAPABILITY } from '../../../../src/shared/bot-runtime-capabilities'
import { BOT_ITEM_LIMITS, type BotItem } from '../../../../src/shared/bots/bot-items'
import {
  BottomDrawer,
  OptionPager,
  useOptionPager
} from '../../components/bottom-drawer/BottomDrawer'
import { MobileSegmentedControl } from '../../components/controls/MobileSegmentedControl'
import { ListGroup, ListRow } from '../../components/list/ListGroup'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { triggerError, triggerSuccess } from '../../platform/haptics/haptics'
import { useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useHostStatusGates } from '../../transport/connection/host-status-gates'
import { MobileBotAvatar } from '../MobileBotAvatar'
import { mobileBotAvatarSource } from '../host-bot-row-facts'
import { addOwnerBotItem } from '../items/bot-item-owner-writes'
import type { MobileBotTarget } from './all-mobile-bot-targets'
import { MobileNewBotTaskBotPicker } from './MobileNewBotTaskBotPicker'
import { mobileNewBotTaskStylesSheet } from './mobile-new-bot-task-styles'
import {
  pickDefaultTaskBotTarget,
  readLastTaskBotKey,
  saveLastTaskBotKey
} from './use-all-mobile-bot-targets'

export type NewBotTaskStartMode = 'start_now' | 'planned'

type SheetPage = 'pick-bot'

export type MobileNewBotTaskSheetProps = {
  visible: boolean
  onClose: () => void
  targets: readonly MobileBotTarget[]
  /** Optional preselected bot key (defaults to last-used bot or first online bot). */
  initialBotKey?: string | null
  onCreated?: (item: BotItem, target: MobileBotTarget, woke: boolean) => void
  showToast?: (message: string) => void
}

function makeRequestId(): string {
  return `mobile-add-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/**
 * Keyboard-safe `+ New Task` sheet for Mobile & Folded Duo.
 * Assigns to any bot across all paired & relayed machines, defaulting to `Start immediately`
 * with a one-tap toggle for `Save as Planned`.
 */
export function MobileNewBotTaskSheet({
  visible,
  onClose,
  targets,
  initialBotKey = null,
  onCreated,
  showToast
}: MobileNewBotTaskSheetProps): React.JSX.Element {
  const styles = useThemedStyles(mobileNewBotTaskStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const pager = useOptionPager<SheetPage>()
  const { forget } = pager

  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [doneMeans, setDoneMeans] = useState('')
  const [showDoneMeans, setShowDoneMeans] = useState(false)
  const [startMode, setStartMode] = useState<NewBotTaskStartMode>('start_now')
  const [pickedBotKey, setPickedBotKey] = useState<string | null>(initialBotKey)
  const [lastBotKey, setLastBotKey] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [errorText, setErrorText] = useState<string | null>(null)
  const requestIdRef = useRef<string>(makeRequestId())

  useEffect(() => {
    if (!visible) {
      return
    }
    forget()
    setTitle('')
    setDescription('')
    setDoneMeans('')
    setShowDoneMeans(false)
    setStartMode('start_now')
    setErrorText(null)
    setSubmitting(false)
    requestIdRef.current = makeRequestId()
    if (initialBotKey) {
      setPickedBotKey(initialBotKey)
    }
    let live = true
    void readLastTaskBotKey().then((saved) => {
      if (live) {
        setLastBotKey(saved)
      }
    })
    return () => {
      live = false
    }
  }, [visible, forget, initialBotKey])

  const selectedTarget = useMemo(() => {
    if (pickedBotKey) {
      const explicit = targets.find((target) => target.key === pickedBotKey)
      if (explicit) {
        return explicit
      }
    }
    return pickDefaultTaskBotTarget(targets, lastBotKey)
  }, [targets, pickedBotKey, lastBotKey])

  const targetGates = useHostStatusGates({
    hostId: selectedTarget?.pairedHostId,
    client: selectedTarget?.client ?? null,
    connState: selectedTarget?.online ? 'connected' : 'disconnected'
  })

  const capabilityChecked = targetGates.hostCapabilities.length > 0
  const hostSupportsAdd =
    !capabilityChecked || targetGates.hostCapabilities.includes(BOTS_ITEM_OWNER_ADD_CAPABILITY)

  const groupedTargets = useMemo(() => {
    const byMachine = new Map<string, { hostName: string; targets: MobileBotTarget[] }>()
    for (const target of targets) {
      const existing = byMachine.get(target.hostKey)
      if (existing) {
        existing.targets.push(target)
      } else {
        byMachine.set(target.hostKey, { hostName: target.hostName, targets: [target] })
      }
    }
    return [...byMachine.values()]
  }, [targets])

  const showMachineBadges = groupedTargets.length > 1
  const trimmedTitle = title.trim()
  const canSubmit =
    !submitting &&
    trimmedTitle.length > 0 &&
    selectedTarget !== null &&
    selectedTarget.online &&
    selectedTarget.client !== null &&
    hostSupportsAdd

  const handleSubmit = async (): Promise<void> => {
    if (!canSubmit || !selectedTarget?.client) {
      return
    }
    setSubmitting(true)
    setErrorText(null)
    const startImmediately = startMode === 'start_now'
    const outcome = await addOwnerBotItem(selectedTarget.client, {
      botId: selectedTarget.bot.id,
      title: trimmedTitle,
      ...(description.trim() ? { description: description.trim() } : {}),
      ...(doneMeans.trim() ? { doneMeans: doneMeans.trim() } : {}),
      status: startImmediately && !selectedTarget.bot.paused ? 'working' : 'planned',
      startImmediately,
      requestId: requestIdRef.current
    })
    setSubmitting(false)

    if (outcome.kind === 'done') {
      void saveLastTaskBotKey(selectedTarget.key)
      triggerSuccess()
      const created = outcome.value.item
      const woke = outcome.value.woke
      showToast?.(
        woke
          ? t('bots.tasks.toast.createdAndWoke', 'Created #{{number}} · started {{bot}}', {
              number: created.number,
              bot: selectedTarget.bot.name
            })
          : t('bots.tasks.toast.createdPlanned', 'Saved #{{number}} for {{bot}}', {
              number: created.number,
              bot: selectedTarget.bot.name
            })
      )
      onCreated?.(created, selectedTarget, woke)
      onClose()
      return
    }

    triggerError()
    setErrorText(
      outcome.kind === 'refused'
        ? outcome.message
        : outcome.kind === 'unknown'
          ? t(
              'bots.tasks.createUnknown',
              'Connection dropped while creating the task. Retry safely uses the same request.'
            )
          : t('bots.tasks.createOffline', '{{host}} is offline.', {
              host: selectedTarget.hostName
            })
    )
  }

  const startModeSegments = useMemo(
    () => [
      {
        value: 'start_now' as const,
        label: t('bots.tasks.startImmediately', 'Start immediately')
      },
      {
        value: 'planned' as const,
        label: t('bots.tasks.saveAsPlanned', 'Save as Planned')
      }
    ],
    [t]
  )

  const submitLabel =
    startMode === 'start_now'
      ? t('bots.tasks.createAndStart', 'Start')
      : t('bots.tasks.createPlanned', 'Save')

  const botPickerPage = (
    <MobileNewBotTaskBotPicker
      groupedTargets={groupedTargets}
      showMachineBadges={showMachineBadges}
      selectedKey={selectedTarget?.key ?? null}
      onPick={(target) => {
        setPickedBotKey(target.key)
        pager.close()
      }}
      onBack={pager.close}
    />
  )

  const mainForm = (
    <View style={styles.page}>
      <SheetHeader
        title={t('bots.tasks.newTask', 'New task')}
        leading={{
          label: t('common.cancel', 'Cancel'),
          onPress: onClose,
          disabled: submitting
        }}
        trailing={{
          label: submitLabel,
          onPress: () => void handleSubmit(),
          disabled: !canSubmit,
          busy: submitting
        }}
      />
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.formContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.fieldBlock}>
          <Text style={styles.fieldLabel}>{t('bots.tasks.field.title', 'Title')}</Text>
          <TextInput
            testID="new-task-title-input"
            style={styles.titleInput}
            value={title}
            onChangeText={setTitle}
            placeholder={t('bots.tasks.titlePlaceholder', 'What should the bot work on?')}
            placeholderTextColor={colors.textMuted}
            maxLength={BOT_ITEM_LIMITS.title}
            returnKeyType="next"
            editable={!submitting}
          />
        </View>

        <View style={styles.fieldBlock}>
          <Text style={styles.fieldLabel}>
            {t('bots.tasks.field.details', 'Details / Instructions')}
          </Text>
          <TextInput
            testID="new-task-description-input"
            style={styles.multilineInput}
            value={description}
            onChangeText={setDescription}
            placeholder={t(
              'bots.tasks.detailsPlaceholder',
              'Optional context, links, or constraints…'
            )}
            placeholderTextColor={colors.textMuted}
            maxLength={BOT_ITEM_LIMITS.description}
            multiline
            textAlignVertical="top"
            editable={!submitting}
          />
        </View>

        <View style={styles.fieldBlock}>
          <Pressable
            testID="new-task-done-means-toggle"
            accessibilityRole="button"
            onPress={() => setShowDoneMeans((prev) => !prev)}
            style={styles.collapseToggle}
          >
            {showDoneMeans ? (
              <ChevronDown size={15} color={colors.textMuted} />
            ) : (
              <ChevronRight size={15} color={colors.textMuted} />
            )}
            <Text style={styles.collapseToggleText}>
              {t('bots.items.field.doneMeans', 'Done means')}
            </Text>
          </Pressable>
          {showDoneMeans ? (
            <TextInput
              testID="new-task-done-means-input"
              style={styles.doneMeansInput}
              value={doneMeans}
              onChangeText={setDoneMeans}
              placeholder={t(
                'bots.tasks.doneMeansPlaceholder',
                'How the bot knows this task is complete…'
              )}
              placeholderTextColor={colors.textMuted}
              maxLength={BOT_ITEM_LIMITS.doneMeans}
              multiline
              textAlignVertical="top"
              editable={!submitting}
            />
          ) : null}
        </View>

        <View style={styles.fieldBlock}>
          <Text style={styles.fieldLabel}>{t('bots.tasks.assignToBot', 'Assign to Bot')}</Text>
          <ListGroup>
            <ListRow
              testID="new-task-bot-picker"
              title={
                selectedTarget
                  ? selectedTarget.bot.name
                  : t('bots.tasks.noBotsAvailable', 'No bots')
              }
              subtitle={selectedTarget && showMachineBadges ? selectedTarget.hostName : undefined}
              leading={
                selectedTarget ? (
                  <MobileBotAvatar avatar={mobileBotAvatarSource(selectedTarget.bot)} size={24} />
                ) : undefined
              }
              picker
              disabled={targets.length === 0 || submitting}
              onPress={() => pager.open('pick-bot')}
            />
          </ListGroup>
        </View>

        <View style={styles.fieldBlock}>
          <MobileSegmentedControl
            segments={startModeSegments}
            selected={startMode}
            onSelect={setStartMode}
            fill
            onSheet
            disabled={submitting}
            testIDPrefix="new-task-mode-"
          />
          <Text style={styles.helperText}>
            {startMode === 'start_now'
              ? selectedTarget?.bot.paused
                ? t(
                    'bots.tasks.pausedStartNote',
                    '{{bot}} is paused — the task will be saved as Planned until resumed.',
                    { bot: selectedTarget.bot.name }
                  )
                : t(
                    'bots.tasks.startNowNote',
                    'Wakes the bot’s Home Chat right away so it starts working.'
                  )
              : t('bots.tasks.savePlannedNote', 'Queues in the bot’s backlog without waking it.')}
          </Text>
        </View>

        {selectedTarget && !hostSupportsAdd ? (
          <View style={styles.noticeBox} testID="new-task-capability-notice">
            <Text style={styles.noticeText}>
              {t(
                'bots.tasks.updateHostForAdd',
                'Update Orca on {{host}} to create bot tasks from mobile.',
                { host: selectedTarget.hostName }
              )}
            </Text>
          </View>
        ) : null}

        {errorText ? (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>{errorText}</Text>
          </View>
        ) : null}
      </ScrollView>
    </View>
  )

  return (
    <BottomDrawer visible={visible} onClose={onClose} dismissible={!submitting} fillAvailable>
      <OptionPager
        pager={pager}
        fill
        main={mainForm}
        page={pager.page === 'pick-bot' ? botPickerPage : null}
      />
    </BottomDrawer>
  )
}
