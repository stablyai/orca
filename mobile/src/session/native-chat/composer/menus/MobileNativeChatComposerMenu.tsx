import { glassSurface } from '../../../../components/glass/glass-surface'
import { MobileNativeChatComposerMenuReservation } from '../field/MobileNativeChatComposerAllocation'
import { useCallback, useLayoutEffect, useMemo, useRef, type RefObject } from 'react'
import {
  MobileNativeChatComposerMenuLayer,
  type ComposerMenuMotion
} from './MobileNativeChatComposerMenuLayer'
import {
  FlatList,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type HostInstance
} from 'react-native'
import { MotionView } from '../../../../components/motion/css-transition'
import { AtSign, FileText, Folder, Package, Terminal } from 'lucide-react-native'
import type { NativeChatPickerItem } from '#shared/native-chat/input/composer/native-chat-picker-items'
import { localizeSkillUnavailableReason } from '#shared/native-chat/input/composer/native-chat-reported-skill'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { isFolderPath } from '#shared/quick-open/quick-open-folder-paths'
import { radii, spacing, type, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { COMPOSER_MENU_MAX_HEIGHT } from './mobile-native-chat-composer-menu-size'
import { MENU_ROWS_PER_GROUP } from './mobile-native-chat-composer-menu'
import type { BotChatRow } from '#shared/bots/chats/bot-chat-row'
import type { MentionBot } from './use-mobile-native-chat-mention-bots'
import { MobileNativeChatComposerBotRow } from './MobileNativeChatComposerBotRows'

/** A room member `@` names instead of a file, e.g. a bot in a group. */
export type ComposerRoomMention = { name: string; icon?: React.ReactNode }

export type ComposerMenuRow =
  | NativeChatPickerItem
  | { kind: 'file'; id: string; path: string }
  | { kind: 'member'; id: string; name: string; icon?: React.ReactNode }
  | MentionBotRow

/** The chat's host's bots under `@`, and one level down a bot's chats. */
export type MentionBotRow =
  | { kind: 'bot'; id: string; bot: MentionBot; chats: boolean; section: 'recent' | 'bots' }
  | { kind: 'bot-back'; id: string; bot: MentionBot }
  | { kind: 'bot-chat'; id: string; bot: MentionBot; chat: BotChatRow }
  | {
      kind: 'bot-chats-state'
      id: string
      bot: MentionBot
      state: 'loading' | 'error' | 'none' | 'no-match'
    }

export function isMentionBotRow(row: ComposerMenuRow): row is MentionBotRow {
  return (
    row.kind === 'bot' ||
    row.kind === 'bot-back' ||
    row.kind === 'bot-chat' ||
    row.kind === 'bot-chats-state'
  )
}

type HeadingGroup = 'command' | 'skill' | 'file' | 'member' | 'recent' | 'bots'

function headingGroupOf(row: ComposerMenuRow | undefined): HeadingGroup | null {
  if (!row) {
    return null
  }
  switch (row.kind) {
    case 'command':
    case 'skill':
    case 'file':
    case 'member':
      return row.kind
    case 'bot':
      return row.section
    default:
      return null
  }
}

function headingLabel(group: HeadingGroup, t: ReturnType<typeof useMobileTranslation>): string {
  switch (group) {
    case 'command':
      return t('components.native-chat.composer.commands', 'Commands')
    case 'skill':
      return t('components.native-chat.composer.skills', 'Skills')
    case 'file':
      return t('components.native-chat.composer.files', 'Files')
    case 'member':
      return t('components.native-chat.composer.agents', 'Agents')
    case 'recent':
      return t('components.native-chat.composer.recent', 'Recent')
    case 'bots':
      return t('components.native-chat.composer.bots', 'Bots')
  }
}

export function MobileNativeChatComposerSuggestions({
  anchorRef,
  ...props
}: {
  anchorRef: RefObject<HostInstance | null>
  rows: readonly ComposerMenuRow[]
  onPick: (row: ComposerMenuRow) => void
  onOpenBotChats?: (row: Extract<ComposerMenuRow, { kind: 'bot' }>) => void
  nestedScrollEnabled?: boolean
}) {
  const open = props.rows.length > 0
  const listed = useRef(props.rows)
  useLayoutEffect(() => {
    if (open) {
      listed.current = props.rows
    }
  })
  return (
    <>
      <MobileNativeChatComposerMenuReservation />
      <MobileNativeChatComposerMenuLayer anchorRef={anchorRef} open={open}>
        {(motion) => (
          <MobileNativeChatComposerMenu
            {...props}
            motion={motion}
            // react-doctor-disable-next-line react-doctor/no-ref-current-in-render
            rows={open ? props.rows : listed.current}
          />
        )}
      </MobileNativeChatComposerMenuLayer>
    </>
  )
}

const keyOfMenuRow = (row: ComposerMenuRow): string => row.id

function headingForRow(
  list: readonly ComposerMenuRow[],
  row: ComposerMenuRow,
  index: number,
  t: ReturnType<typeof useMobileTranslation>
): string | undefined {
  const group = headingGroupOf(row)
  return group !== null && headingGroupOf(list[index - 1]) !== group
    ? headingLabel(group, t)
    : undefined
}

function boundNestedMenuRows(rows: readonly ComposerMenuRow[]): ComposerMenuRow[] {
  let bots = 0
  return rows.filter((row) => {
    if (row.kind !== 'bot' || row.section !== 'bots') {
      return true
    }
    bots += 1
    return bots <= MENU_ROWS_PER_GROUP
  })
}

export function MobileNativeChatComposerMenu({
  rows,
  onPick,
  onOpenBotChats,
  nestedScrollEnabled,
  motion
}: {
  rows: readonly ComposerMenuRow[]
  onPick: (row: ComposerMenuRow) => void
  onOpenBotChats?: (row: Extract<ComposerMenuRow, { kind: 'bot' }>) => void
  nestedScrollEnabled?: boolean
  motion?: ComposerMenuMotion
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const nestedRows = useMemo(
    () => (nestedScrollEnabled ? boundNestedMenuRows(rows) : null),
    [nestedScrollEnabled, rows]
  )
  const renderMenuRow = useCallback(
    (row: ComposerMenuRow, heading: string | undefined) => (
      <View key={row.id}>
        {heading ? <Text style={styles.heading}>{heading}</Text> : null}
        {isMentionBotRow(row) ? (
          <MobileNativeChatComposerBotRow row={row} onPick={onPick} onOpenChats={onOpenBotChats} />
        ) : (
          <MenuRow row={row} onPick={onPick} />
        )}
      </View>
    ),
    [onOpenBotChats, onPick, styles.heading]
  )
  const renderItem = useCallback(
    ({ item, index }: { item: ComposerMenuRow; index: number }) =>
      renderMenuRow(item, headingForRow(rows, item, index, t)),
    [renderMenuRow, rows, t]
  )
  return (
    <MotionView
      ref={motion?.ref}
      testID="native-chat-composer-menu-card"
      style={[styles.card, motion?.style]}
    >
      {nestedRows ? (
        // Inside a vertical ScrollView (queued-message editor), keep a bounded plain ScrollView so RN never nests a VirtualizedList.
        <ScrollView keyboardShouldPersistTaps="always" nestedScrollEnabled style={styles.scroll}>
          {nestedRows.map((row, index) =>
            renderMenuRow(row, headingForRow(nestedRows, row, index, t))
          )}
        </ScrollView>
      ) : (
        <FlatList
          data={rows}
          keyExtractor={keyOfMenuRow}
          renderItem={renderItem}
          keyboardShouldPersistTaps="always"
          style={styles.scroll}
          initialNumToRender={12}
          maxToRenderPerBatch={12}
          windowSize={5}
          removeClippedSubviews={Platform.OS !== 'web'}
        />
      )}
    </MotionView>
  )
}

function MenuRow({
  row,
  onPick
}: {
  row: Exclude<ComposerMenuRow, MentionBotRow>
  onPick: (row: ComposerMenuRow) => void
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const Icon =
    row.kind === 'skill'
      ? Package
      : row.kind === 'command'
        ? Terminal
        : row.kind === 'member'
          ? AtSign
          : isFolderPath(row.path)
            ? Folder
            : FileText
  const unavailableReason =
    row.kind === 'skill' && row.unavailableReason
      ? localizeSkillUnavailableReason(row.unavailableReason, t)
      : null
  const description =
    row.kind === 'file' || row.kind === 'member' ? null : (unavailableReason ?? row.description)
  const label = row.kind === 'file' ? row.path : row.kind === 'member' ? row.name : row.token
  const member = row.kind === 'member'
  const unavailable = unavailableReason !== null
  return (
    <Pressable
      disabled={unavailable}
      accessibilityRole="button"
      accessibilityState={{ disabled: unavailable }}
      accessibilityLabel={
        unavailableReason
          ? `${label}, ${unavailableReason}`
          : row.kind === 'skill' && row.location
            ? `${row.token}, ${row.location}`
            : label
      }
      style={({ pressed }) => [
        styles.row,
        (member || row.kind === 'file') && styles.memberRow,
        unavailable && styles.rowUnavailable,
        pressed && !unavailable && styles.rowPressed
      ]}
      onPress={() => onPick(row)}
    >
      {row.kind === 'member' && row.icon ? (
        row.icon
      ) : (
        <Icon
          size={16}
          color={colors.textSecondary}
          strokeWidth={2}
          style={row.kind === 'file' ? undefined : styles.icon}
        />
      )}
      <View style={styles.body}>
        <View style={styles.nameLine}>
          <Text style={[styles.name, member ? styles.memberName : styles.code]} numberOfLines={1}>
            {label}
          </Text>
          {row.kind !== 'file' && row.kind !== 'member' && row.argumentHint ? (
            <Text style={styles.hint} numberOfLines={1}>
              {row.argumentHint}
            </Text>
          ) : null}
        </View>
        {description ? (
          <Text style={styles.description} numberOfLines={2}>
            {description}
          </Text>
        ) : null}
        {row.kind === 'skill' && row.location ? (
          <Text style={styles.description}>{row.location}</Text>
        ) : null}
      </View>
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors, scheme) => ({
  card: {
    flexShrink: 1,
    marginHorizontal: 10,
    marginBottom: spacing.sm,
    paddingVertical: 6,
    borderRadius: radii.menu,
    ...glassSurface('docked', scheme, {
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.composerBorder,
      backgroundColor: colors.chatPanel
    }),
    overflow: 'hidden'
  },
  scroll: {
    maxHeight: COMPOSER_MENU_MAX_HEIGHT
  },
  // A list's section header: sentence case, at the rows' edge.
  heading: {
    ...type.sectionHeader,
    color: colors.textSecondary,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    paddingBottom: spacing.xs
  },
  row: {
    flexDirection: 'row',
    gap: 10,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    minHeight: 44
  },
  // A room member reads like the agent chat's `@` bot rows: a face and its name, not code.
  memberRow: {
    alignItems: 'center'
  },
  rowPressed: {
    backgroundColor: colors.translucentFill
  },
  rowUnavailable: {
    opacity: 0.5
  },
  icon: {
    marginTop: 2
  },
  body: {
    flex: 1,
    minWidth: 0,
    gap: 2
  },
  nameLine: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 6
  },
  name: {
    flexShrink: 1,
    color: colors.textPrimary
  },
  code: {
    fontFamily: typography.monoFamily,
    fontSize: type.codeDense.fontSize
  },
  memberName: {
    ...type.rowTitle
  },
  hint: {
    flexShrink: 1,
    color: colors.textMuted,
    fontFamily: typography.monoFamily,
    fontSize: typography.metaSize
  },
  description: {
    color: colors.textMuted,
    fontSize: type.meta.fontSize,
    lineHeight: type.meta.lineHeight
  }
}))
