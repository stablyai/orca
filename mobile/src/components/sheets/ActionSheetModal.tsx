import { Fragment, useRef, type ReactNode } from 'react'
import { Edit3, Trash2, type LucideIcon } from 'lucide-react-native'
import { View } from '../../ui/primitives'
import { Text } from '../../ui/components/Text'
import { BottomDrawer } from '../bottom-drawer/BottomDrawer'
import { SheetHeader } from '../nav-bar/SheetHeader'
import {
  SheetActionRow,
  SheetCancelRow,
  SheetGroupBand,
  SheetRowSeparator,
  SheetRows
} from './sheet-rows'

export type ActionSheetAction = {
  id?: string
  label: string
  icon?: LucideIcon
  renderIcon?: () => ReactNode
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
  onPress: () => void
}

type Props = {
  visible: boolean
  /** Text, or Text-compatible nodes such as a marked name. */
  title?: ReactNode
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
  const groups = (
    actions.some((action) => action.group !== undefined)
      ? groupActions(actions)
      : groupDestructive
        ? [
            { key: 'actions', actions: actions.filter((action) => !action.destructive) },
            { key: 'destructive', actions: actions.filter((action) => action.destructive) }
          ]
        : [{ key: 'actions', actions }]
  ).filter((group) => group.actions.length > 0)
  const centered = centeredTitle && title !== undefined && title !== null && title !== ''
  const plainHeader = !centered && !headerIcon && Boolean(title || message)
  return (
    <>
      {centered ? (
        <>
          <SheetHeader
            title={title}
            titleAccessibilityLabel={titleAccessibilityLabel}
            subtitle={subtitle}
            subtitleAccessibilityLabel={subtitleAccessibilityLabel}
          />
          {message ? (
            <Text variant="footnote" tone="muted" className="px-4 pb-2 text-center">
              {message}
            </Text>
          ) : null}
        </>
      ) : headerIcon ? (
        // Names the subject like a ListRow's tile: a 40 fill tile, the title over its message.
        <View className="flex-row items-center gap-3 pb-3">
          <View className="size-10 items-center justify-center rounded-md bg-fill">
            {headerIcon}
          </View>
          <View className="min-w-0 flex-1">
            {title ? (
              <Text
                variant="headline"
                numberOfLines={1}
                accessibilityRole="header"
                accessibilityLabel={titleAccessibilityLabel}
              >
                {title}
              </Text>
            ) : null}
            {message ? (
              <Text variant="subhead" tone="muted" numberOfLines={1}>
                {message}
              </Text>
            ) : null}
          </View>
        </View>
      ) : plainHeader ? (
        // Paper's action-sheet message: footnote, muted, centred, 12 above and below.
        <View className="gap-0.5 py-3">
          {title ? (
            <Text
              variant="footnote"
              weight="semibold"
              tone="muted"
              numberOfLines={1}
              accessibilityLabel={titleAccessibilityLabel}
              className="text-center"
            >
              {title}
            </Text>
          ) : null}
          {message ? (
            <Text variant="footnote" tone="muted" className="text-center">
              {message}
            </Text>
          ) : null}
        </View>
      ) : null}

      {children}

      <SheetRows className={centered ? 'pt-2' : undefined}>
        {plainHeader && groups.length > 0 ? <SheetRowSeparator /> : null}
        {groups.map((group, index) => (
          <Fragment key={group.key}>
            {index > 0 ? <SheetGroupBand /> : null}
            {group.actions.map((action, row) => (
              <Fragment key={action.id ?? action.label}>
                {row > 0 ? <SheetRowSeparator /> : null}
                <SheetActionRow
                  label={action.label}
                  accessibilityLabel={action.accessibilityLabel}
                  hint={action.hint}
                  hintLines={action.hintLines}
                  status={action.status}
                  icon={
                    action.renderIcon
                      ? undefined
                      : iconForAction(action.label, action.destructive, action.icon)
                  }
                  renderIcon={action.renderIcon}
                  checked={action.checked ? true : undefined}
                  navigates={action.navigates}
                  destructive={action.destructive}
                  disabled={action.disabled}
                  loading={action.loading}
                  onPress={() => {
                    action.onPress()
                    if (!action.skipAutoClose && onClose) {
                      onClose()
                    }
                  }}
                />
              </Fragment>
            ))}
          </Fragment>
        ))}
        {cancelLabel && onClose ? (
          <>
            {groups.length > 0 ? <SheetGroupBand /> : null}
            <SheetCancelRow label={cancelLabel} onPress={onClose} />
          </>
        ) : null}
      </SheetRows>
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
  titleAccessibilityLabel,
  message,
  headerIcon,
  centeredTitle,
  subtitle,
  groupDestructive,
  actions,
  cancelLabel,
  onClose,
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
