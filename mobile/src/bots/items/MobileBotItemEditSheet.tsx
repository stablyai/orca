import { useEffect, useRef, useState } from 'react'
import { ScrollView, Text, TextInput, View } from 'react-native'
import { BOT_ITEM_LIMITS, type BotItem } from '../../../../src/shared/bots/bot-items'
import { ListRow } from '../../components/list/ListRow'
import { BottomDrawer } from '../../components/bottom-drawer/BottomDrawer'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { triggerError, triggerSuccess } from '../../platform/haptics/haptics'
import { radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { editOwnerBotItem } from './bot-item-owner-writes'

export function MobileBotItemEditSheet({
  visible,
  item,
  botId,
  client,
  hostName,
  onClose,
  onSaved,
  onConflict,
  showToast
}: {
  visible: boolean
  item: BotItem | null
  botId: string
  client: RpcClient | null
  hostName: string
  onClose: () => void
  onSaved: () => void
  onConflict: () => void
  showToast: (message: string) => void
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [doneMeans, setDoneMeans] = useState('')
  const [baseItem, setBaseItem] = useState<BotItem | null>(null)
  const [saving, setSaving] = useState(false)
  const [errorText, setErrorText] = useState<string | null>(null)
  const initializedUidRef = useRef<string | null>(null)

  useEffect(() => {
    if (!visible || !item) {
      initializedUidRef.current = null
      return
    }
    if (initializedUidRef.current === item.uid) {
      return
    }
    initializedUidRef.current = item.uid
    setBaseItem(item)
    setTitle(item.title)
    setDescription(item.description ?? '')
    setDoneMeans(item.doneMeans ?? '')
    setErrorText(null)
    setSaving(false)
  }, [visible, item])

  const baseline = baseItem ?? item
  const newerItem =
    baseline && item?.uid === baseline.uid && item.version !== baseline.version ? item : null
  const trimmedTitle = title.trim()
  const changed =
    baseline !== null &&
    (trimmedTitle !== baseline.title ||
      description !== (baseline.description ?? '') ||
      doneMeans !== (baseline.doneMeans ?? ''))
  const canSave =
    !saving &&
    !newerItem &&
    baseline !== null &&
    client !== null &&
    trimmedTitle.length > 0 &&
    changed

  const reviewLatest = (): void => {
    if (!newerItem || !baseline || saving) {
      return
    }
    if (trimmedTitle === baseline.title) {
      setTitle(newerItem.title)
    }
    if (description === (baseline.description ?? '')) {
      setDescription(newerItem.description ?? '')
    }
    if (doneMeans === (baseline.doneMeans ?? '')) {
      setDoneMeans(newerItem.doneMeans ?? '')
    }
    setBaseItem(newerItem)
    setErrorText(null)
  }

  const handleSave = async (): Promise<void> => {
    if (!canSave || !baseline || !client) {
      return
    }
    setSaving(true)
    setErrorText(null)
    const outcome = await editOwnerBotItem(client, {
      botId,
      item: baseline.uid,
      expectedVersion: baseline.version,
      ...(trimmedTitle !== baseline.title ? { title: trimmedTitle } : {}),
      ...(description !== (baseline.description ?? '') ? { description } : {}),
      ...(doneMeans !== (baseline.doneMeans ?? '') ? { doneMeans } : {})
    })
    setSaving(false)
    if (outcome.kind === 'done') {
      triggerSuccess()
      showToast(t('bots.items.toast.edited', 'Updated #{{number}}', { number: baseline.number }))
      onSaved()
      onClose()
      return
    }
    triggerError()
    if (outcome.kind === 'refused' && outcome.code === 'item_changed') {
      onConflict()
    }
    setErrorText(
      outcome.kind === 'refused'
        ? outcome.message
        : outcome.kind === 'unknown'
          ? t('bots.items.editUnknown', 'Connection dropped; the update may have landed.')
          : t('bots.tasks.createOffline', '{{host}} is offline.', { host: hostName })
    )
  }

  return (
    <BottomDrawer visible={visible} onClose={onClose} dismissible={!saving} fillAvailable>
      <View style={styles.page}>
        <SheetHeader
          title={t('bots.items.edit.title', 'Edit task')}
          leading={{
            label: t('common.cancel', 'Cancel'),
            onPress: onClose,
            disabled: saving
          }}
          trailing={{
            label: t('common.save', 'Save'),
            onPress: () => void handleSave(),
            disabled: !canSave,
            busy: saving
          }}
        />
        <ScrollView
          style={styles.scroll}
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <View style={styles.field}>
            <Text style={styles.label}>{t('bots.tasks.field.title', 'Title')}</Text>
            <TextInput
              testID="edit-item-title-input"
              style={styles.input}
              value={title}
              onChangeText={setTitle}
              maxLength={BOT_ITEM_LIMITS.title}
              editable={!saving}
            />
          </View>
          <View style={styles.field}>
            <Text style={styles.label}>
              {t('bots.tasks.field.details', 'Details / Instructions')}
            </Text>
            <TextInput
              testID="edit-item-description-input"
              style={styles.multiline}
              value={description}
              onChangeText={setDescription}
              maxLength={BOT_ITEM_LIMITS.description}
              multiline
              textAlignVertical="top"
              placeholder={t(
                'bots.tasks.detailsPlaceholder',
                'Optional context, links, or constraints…'
              )}
              placeholderTextColor={colors.textMuted}
              editable={!saving}
            />
          </View>
          <View style={styles.field}>
            <Text style={styles.label}>{t('bots.items.field.doneMeans', 'Done means')}</Text>
            <TextInput
              testID="edit-item-done-means-input"
              style={styles.doneMeans}
              value={doneMeans}
              onChangeText={setDoneMeans}
              maxLength={BOT_ITEM_LIMITS.doneMeans}
              multiline
              textAlignVertical="top"
              placeholder={t(
                'bots.tasks.doneMeansPlaceholder',
                'How the bot knows this task is complete…'
              )}
              placeholderTextColor={colors.textMuted}
              editable={!saving}
            />
          </View>
          {newerItem ? (
            <ListRow
              title={t('bots.items.edit.reviewLatest', 'Review latest version')}
              subtitle={t(
                'bots.items.edit.reviewLatestDetail',
                'Refresh untouched fields and keep your edits.'
              )}
              disabled={saving}
              onPress={reviewLatest}
            />
          ) : null}
          {errorText ? (
            <View style={styles.errorBox}>
              <Text style={styles.errorText}>{errorText}</Text>
            </View>
          ) : null}
        </ScrollView>
      </View>
    </BottomDrawer>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  page: { flex: 1 },
  scroll: { flex: 1 },
  content: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
    paddingBottom: spacing.xl,
    gap: spacing.md
  },
  field: { gap: spacing.xs },
  label: { ...type.footnote, color: colors.textMuted, paddingHorizontal: 2 },
  input: {
    ...type.body,
    color: colors.textPrimary,
    backgroundColor: colors.sheetGroup,
    borderRadius: radii.surface,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
    minHeight: 44
  },
  multiline: {
    ...type.body,
    color: colors.textPrimary,
    backgroundColor: colors.sheetGroup,
    borderRadius: radii.surface,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
    minHeight: 100,
    maxHeight: 200
  },
  doneMeans: {
    ...type.body,
    color: colors.textPrimary,
    backgroundColor: colors.sheetGroup,
    borderRadius: radii.surface,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
    minHeight: 68,
    maxHeight: 140
  },
  errorBox: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radii.surface,
    backgroundColor: colors.sheetGroup
  },
  errorText: { ...type.footnote, color: colors.statusRed }
}))
