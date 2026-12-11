import { useRef, type ReactNode } from 'react'
import { ActivityIndicator, Pressable, View, Text } from 'react-native'
import { Edit3, Trash2, type LucideIcon } from 'lucide-react-native'
import { radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { BottomDrawer } from '../bottom-drawer/BottomDrawer'
import { SheetHeader } from '../nav-bar/SheetHeader'
import { QuickActions, splitQuickActions } from './QuickActions'
import { LIST_LEADING_INSET, LIST_ROW_PADDING, ListGroup, ListRow } from '../list/ListGroup'

export type ActionSheetAction = {
  id?: string
  label: string
  icon?: LucideIcon
  renderIcon?: () => ReactNode
  /** A slot before the label, for a status dot; a pull-down menu draws it, a sheet ignores it. */
  renderLeading?: () => ReactNode
  /** Lines the label may wrap to in a pull-down menu; a sheet ignores it. */
  labelLines?: number
  destructive?: boolean
  disabled?: boolean
  hint?: string
  hintLines?: number
  accessibilityLabel?: string
  /** Short trailing state, e.g. "↑2" or "Up to date". */
  status?: string
  /** Marks the choice that is current, as a trailing check. */
  checked?: boolean
  /** Pushes another page (or a page inside this sheet): a trailing chevron. */
  navigates?: boolean
  /** Actions sharing a group sit in one rounded group, the groups in order of first use. */
  group?: string
  loading?: boolean
  skipAutoClose?: boolean
  closeBeforePress?: boolean
  /** A menu's row, once the finger has stayed on it: reads what its screen opens on. */
  readAhead?: () => void
  onPress: () => void
}

type Props = {
  visible: boolean
  /** Text, or Text-compatible nodes such as a marked name. */
  title?: ReactNode
  /** How many lines an uncentred title may take; one unless said. */
  titleLines?: number
  /** What a screen reader hears for a title that is not plain text. */
  titleAccessibilityLabel?: string
  message?: string
  /** Names the subject with its icon: drawn in a tile, with the title large and the message under it. */
  headerIcon?: ReactNode
  /** The sheet header every sheet draws: the title centred under the grabber, no close button. */
  centeredTitle?: boolean
  /** One short line under a centred title, e.g. what kind of tab it is. */
  subtitle?: string
  subtitleAccessibilityLabel?: string
  /** Puts destructive actions in their own group below the rest. */
  groupDestructive?: boolean
  actions: ActionSheetAction[]
  /** A centred Cancel row in its own group, for a question that must offer a way out. */
  cancelLabel?: string
  onClose: () => void
  onDismissChange?: (dismissing: boolean) => void
  /** Runs once the sheet has slid away, after any closeBeforePress action. */
  onAfterClose?: () => void
}

function iconForAction(label: string, destructive?: boolean, icon?: LucideIcon): LucideIcon {
  if (icon) {
    return icon
  }
  if (destructive || /delete|remove/i.test(label)) {
    return Trash2
  }
  return Edit3
}

type ContentProps = {
  title?: ReactNode
  titleLines?: number
  titleAccessibilityLabel?: string
  message?: string
  headerIcon?: ReactNode
  centeredTitle?: boolean
  subtitle?: string
  subtitleAccessibilityLabel?: string
  groupDestructive?: boolean
  /** Drawn between the header and the actions. */
  children?: ReactNode
  actions: ActionSheetAction[]
  cancelLabel?: string
  onClose?: () => void
}

export function ActionSheetContent({
  title,
  titleLines = 1,
  titleAccessibilityLabel,
  message,
  headerIcon,
  centeredTitle = false,
  subtitle,
  subtitleAccessibilityLabel,
  groupDestructive = false,
  children,
  actions,
  cancelLabel,
  onClose
}: ContentProps) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const { quick, listed } = splitQuickActions(actions)
  const run = (action: ActionSheetAction) => {
    action.onPress()
    if (!action.skipAutoClose && onClose) {
      onClose()
    }
  }
  const groups = (
    actions.some((action) => action.group !== undefined)
      ? groupActions(listed)
      : groupDestructive
        ? [
            { key: 'actions', actions: listed.filter((action) => !action.destructive) },
            { key: 'destructive', actions: listed.filter((action) => action.destructive) }
          ]
        : [{ key: 'actions', actions: listed }]
  ).filter((group) => group.actions.length > 0)
  const centered = centeredTitle && title !== undefined && title !== null && title !== ''
  return (
    <>
      {centered ? (
        <>
          <SheetHeader
            title={title}
            titleAccessibilityLabel={titleAccessibilityLabel}
            subtitle={subtitle}
            subtitleAccessibilityLabel={subtitleAccessibilityLabel}
            onClose={onClose}
          />
          {message ? <Text style={styles.centeredMessage}>{message}</Text> : null}
        </>
      ) : headerIcon ? (
        <View style={[styles.header, styles.subjectHeader]}>
          <View style={styles.subjectTile}>{headerIcon}</View>
          <View style={styles.subjectText}>
            {title ? (
              <Text
                style={styles.subjectTitle}
                numberOfLines={1}
                accessibilityRole="header"
                accessibilityLabel={titleAccessibilityLabel}
              >
                {title}
              </Text>
            ) : null}
            {message ? (
              <Text style={styles.subjectMessage} numberOfLines={1}>
                {message}
              </Text>
            ) : null}
          </View>
        </View>
      ) : (
        (title || message) && (
          <View style={styles.header}>
            {title ? (
              <Text
                style={styles.title}
                numberOfLines={titleLines}
                accessibilityLabel={titleAccessibilityLabel}
              >
                {title}
              </Text>
            ) : null}
            {message ? <Text style={styles.message}>{message}</Text> : null}
          </View>
        )
      )}

      {children}

      {quick.length > 0 ? <QuickActions actions={quick} onPress={run} /> : null}

      {groups.map((group, index) => (
        <ListGroup
          key={group.key}
          separatorInset={LIST_LEADING_INSET}
          style={centered ? styles.titledGroup : index > 0 ? styles.laterGroup : undefined}
        >
          {group.actions.map((action) => {
            const Icon = iconForAction(action.label, action.destructive, action.icon)
            return (
              <ListRow
                key={action.id ?? action.label}
                title={action.label}
                subtitle={action.hint}
                subtitleLines={action.hintLines}
                accessibilityLabel={action.accessibilityLabel}
                value={action.status}
                leading={
                  action.renderIcon?.() ?? (
                    <Icon
                      size={22}
                      strokeWidth={1.8}
                      color={action.destructive ? colors.statusRed : colors.textPrimary}
                    />
                  )
                }
                accessory={
                  action.loading ? (
                    <ActivityIndicator size="small" color={colors.textSecondary} />
                  ) : undefined
                }
                selected={action.checked ? true : undefined}
                navigates={action.navigates}
                destructive={action.destructive}
                disabled={action.disabled}
                busy={action.loading}
                onPress={() => run(action)}
              />
            )
          })}
        </ListGroup>
      ))}
      {cancelLabel && onClose ? (
        <ListGroup
          style={centered ? styles.titledGroup : groups.length > 0 ? styles.laterGroup : undefined}
        >
          <Pressable
            accessibilityRole="button"
            onPress={onClose}
            style={({ pressed }) => [styles.cancelRow, pressed && styles.cancelPressed]}
          >
            <Text style={styles.cancelLabel}>{cancelLabel}</Text>
          </Pressable>
        </ListGroup>
      ) : null}
    </>
  )
}

function groupActions(
  actions: readonly ActionSheetAction[]
): { key: string; actions: ActionSheetAction[] }[] {
  const groups = new Map<string, ActionSheetAction[]>()
  for (const action of actions) {
    const key = action.group ?? ''
    groups.set(key, [...(groups.get(key) ?? []), action])
  }
  return [...groups].map(([key, grouped]) => ({ key: key || 'actions', actions: grouped }))
}

export function ActionSheetModal({
  visible,
  title,
  titleLines,
  titleAccessibilityLabel,
  message,
  headerIcon,
  centeredTitle,
  subtitle,
  groupDestructive,
  actions,
  cancelLabel,
  onClose,
  onDismissChange,
  onAfterClose
}: Props) {
  const pendingActionRef = useRef<(() => void) | null>(null)
  const sequencedActions = actions.map((action) =>
    action.closeBeforePress
      ? {
          ...action,
          onPress: () => {
            pendingActionRef.current = action.onPress
          }
        }
      : action
  )

  return (
    <BottomDrawer
      visible={visible}
      onClose={onClose}
      onDismissChange={onDismissChange}
      onAfterClose={() => {
        // Wait for iOS sheet window to unmount before presenting another native modal.
        const pendingAction = pendingActionRef.current
        pendingActionRef.current = null
        pendingAction?.()
        onAfterClose?.()
      }}
      dragContentToDismiss
    >
      <ActionSheetContent
        title={title}
        titleLines={titleLines}
        titleAccessibilityLabel={titleAccessibilityLabel}
        message={message}
        headerIcon={headerIcon}
        centeredTitle={centeredTitle}
        subtitle={subtitle}
        groupDestructive={groupDestructive}
        actions={sequencedActions}
        cancelLabel={cancelLabel}
        onClose={onClose}
      />
    </BottomDrawer>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  header: {
    paddingHorizontal: LIST_ROW_PADDING,
    paddingTop: spacing.xs,
    paddingBottom: spacing.lg
  },
  // What the sheet is about, at its top left, as iOS's share sheet names it.
  title: { fontSize: 17, lineHeight: 22, fontWeight: '600', color: colors.textPrimary },
  message: {
    fontSize: 15,
    lineHeight: 20,
    color: colors.textSecondary
  },
  subjectHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingBottom: spacing.md
  },
  subjectTile: {
    width: 48,
    height: 48,
    borderRadius: radii.control,
    backgroundColor: colors.translucentFill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  subjectText: { flex: 1, minWidth: 0, gap: 2 },
  subjectTitle: { fontSize: 17, fontWeight: '600', color: colors.textPrimary },
  subjectMessage: { fontSize: 15, color: colors.textSecondary },
  // Under a centred title, spaced as the composer's + sheet; a message wraps between them.
  centeredMessage: {
    ...type.footnote,
    color: colors.textSecondary,
    textAlign: 'center',
    paddingHorizontal: spacing.lg
  },
  titledGroup: { marginTop: spacing.lg },
  laterGroup: { marginTop: spacing.md },
  // A ListRow, centred: the row answers the sheet rather than naming a thing.
  cancelRow: { minHeight: 56, alignItems: 'center', justifyContent: 'center' },
  cancelPressed: { backgroundColor: colors.translucentFill },
  cancelLabel: { fontSize: 17, color: colors.textPrimary }
}))
