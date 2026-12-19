import { Pressable, StyleSheet, Text, View } from 'react-native'
import { Pencil, Trash2 } from 'lucide-react-native'
import { BottomDrawer } from '../../../../components/bottom-drawer/BottomDrawer'
import { SheetHeader } from '../../../../components/nav-bar/SheetHeader'
import { SheetPrimaryButton } from '../../../../components/sheets/SheetPrimaryButton'
import { SheetSecondaryButton } from '../../../../components/sheets/SheetSecondaryButton'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useWindowSafeAreaInsets } from '../../../../layout/side-safe-area'
import { triggerSelection } from '../../../../platform/haptics/haptics'
import { pressedStyle, radii, spacing, type } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import type { MobileNativeChatDraftAnnotation } from './mobile-native-chat-annotations'

/** Review sheet listing saved quote-comment pairs with edit, delete, clear-all, and send-all actions. */
export function MobileNativeChatAnnotationsSheet({
  visible,
  dismissKeyboardOnHide,
  annotations,
  canSend,
  sending,
  onEdit,
  onDelete,
  onClearAll,
  onSendAll,
  onClose
}: {
  visible: boolean
  dismissKeyboardOnHide?: boolean
  annotations: readonly MobileNativeChatDraftAnnotation[]
  canSend: boolean
  sending: boolean
  onEdit: (annotation: MobileNativeChatDraftAnnotation) => void
  onDelete: (id: string) => void
  onClearAll: () => void
  onSendAll: () => void
  onClose: () => void
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const insets = useWindowSafeAreaInsets()
  const count = annotations.length
  const title =
    count === 1
      ? t('chat.annotations.count_one', '{{count}} annotation', { count })
      : t('chat.annotations.count_other', '{{count}} annotations', { count })
  const sendAllCountLabel = t('chat.annotations.sendAllCount', 'Send all ({{count}})', { count })
  const clearAllLabel = t('chat.annotations.clearAll', 'Clear all')

  const footer =
    count > 0 ? (
      <View
        testID="annotations-sheet-footer"
        style={[styles.footer, { paddingBottom: insets.bottom + spacing.lg }]}
      >
        <SheetPrimaryButton
          testID="annotations-sheet-send-all"
          label={sendAllCountLabel}
          disabled={!canSend || sending}
          busy={sending}
          onPress={onSendAll}
        />
        <SheetSecondaryButton
          label={clearAllLabel}
          accessibilityLabel={clearAllLabel}
          disabled={sending}
          onPress={() => {
            triggerSelection()
            onClearAll()
            onClose()
          }}
        />
      </View>
    ) : undefined

  return (
    <BottomDrawer
      visible={visible}
      dismissKeyboardOnHide={dismissKeyboardOnHide}
      onClose={onClose}
      contentScrollable
      footer={footer}
    >
      <View testID="annotations-review-sheet">
        <SheetHeader title={title} onClose={onClose} />
        <View style={styles.list}>
          {annotations.map((note, index) => (
            <View key={note.id} testID={`annotation-item-${index}`} style={styles.card}>
              <View style={styles.cardHeader}>
                <Text style={styles.indexLabel}>{`#${index + 1}`}</Text>
                <View style={styles.cardActions}>
                  <Pressable
                    testID={`annotation-edit-${index}`}
                    accessibilityRole="button"
                    accessibilityLabel={t(
                      'chat.annotations.editItem',
                      'Edit annotation {{index}}',
                      {
                        index: index + 1
                      }
                    )}
                    disabled={sending}
                    onPress={() => onEdit(note)}
                    style={({ pressed }) => [
                      styles.iconButton,
                      sending && styles.iconButtonDisabled,
                      pressed && pressedStyle
                    ]}
                  >
                    <Pencil size={15} color={colors.textSecondary} strokeWidth={2} />
                  </Pressable>
                  <Pressable
                    testID={`annotation-delete-${index}`}
                    accessibilityRole="button"
                    accessibilityLabel={t(
                      'chat.annotations.deleteItem',
                      'Delete annotation {{index}}',
                      { index: index + 1 }
                    )}
                    disabled={sending}
                    onPress={() => {
                      triggerSelection()
                      onDelete(note.id)
                    }}
                    style={({ pressed }) => [
                      styles.iconButton,
                      sending && styles.iconButtonDisabled,
                      pressed && pressedStyle
                    ]}
                  >
                    <Trash2 size={15} color={colors.statusRed} strokeWidth={2} />
                  </Pressable>
                </View>
              </View>
              <View style={styles.quoteBlock}>
                <View style={styles.quoteBar} />
                <Text style={styles.quoteText} numberOfLines={3}>
                  {note.quote}
                </Text>
              </View>
              <Text style={styles.commentText}>{note.comment}</Text>
            </View>
          ))}
        </View>
      </View>
    </BottomDrawer>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  list: {
    paddingBottom: spacing.md,
    gap: spacing.sm
  },
  card: {
    backgroundColor: colors.sheetGroup,
    borderRadius: radii.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    padding: spacing.md,
    gap: spacing.sm
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between'
  },
  indexLabel: {
    ...type.meta,
    fontWeight: '600',
    color: colors.textMuted
  },
  cardActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs
  },
  iconButton: {
    width: 44,
    height: 44,
    borderRadius: radii.control,
    alignItems: 'center',
    justifyContent: 'center'
  },
  iconButtonDisabled: {
    opacity: 0.4
  },
  quoteBlock: {
    flexDirection: 'row',
    gap: spacing.sm
  },
  quoteBar: {
    width: 3,
    borderRadius: radii.pill,
    backgroundColor: colors.inputBorder
  },
  quoteText: {
    flex: 1,
    ...type.rowSubtitle,
    color: colors.textSecondary
  },
  commentText: {
    ...type.body,
    color: colors.textPrimary
  },
  footer: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    gap: spacing.xs,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.separator
  }
}))
