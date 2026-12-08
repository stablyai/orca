import { MobileNativeChatComposerMenuReservation } from '../field/MobileNativeChatComposerAllocation'
import type { RefObject } from 'react'
import { MobileNativeChatComposerMenuLayer } from './MobileNativeChatComposerMenuLayer'
import type { HostInstance } from 'react-native'
import { AtSign, FileText, Folder, Package, Terminal } from 'lucide-react-native'
import type { NativeChatPickerItem } from '../../../../../../src/shared/native-chat/input/composer/native-chat-picker-items'
import { localizeSkillUnavailableReason } from '../../../../../../src/shared/native-chat/input/composer/native-chat-reported-skill'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { isFolderPath } from '../../../../../../src/shared/quick-open/quick-open-folder-paths'
import { Text } from '../../../../ui/components/Text'
import { Icon } from '../../../../ui/icon'
import { cn, MotionSurface, Pressable, ScrollView, View } from '../../../../ui/primitives'
import { pressFillStyle } from '../../../../ui/press'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import { COMPOSER_MENU_MAX_HEIGHT } from './mobile-native-chat-composer-menu-size'
import type { BotChatRow } from '../../../../../../src/shared/bots/bot-chat-row'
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
  | { kind: 'bot'; id: string; bot: MentionBot; chats: boolean }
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

const HEADINGS: Partial<Record<ComposerMenuRow['kind'], string>> = {
  command: 'Commands',
  skill: 'Skills',
  file: 'Files',
  member: 'Agents',
  bot: 'Agents'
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
  return (
    <>
      <MobileNativeChatComposerMenuReservation />
      {props.rows.length > 0 ? (
        <MobileNativeChatComposerMenuLayer anchorRef={anchorRef}>
          <MobileNativeChatComposerMenu {...props} />
        </MobileNativeChatComposerMenuLayer>
      ) : null}
    </>
  )
}

export function MobileNativeChatComposerMenu({
  rows,
  onPick,
  onOpenBotChats,
  nestedScrollEnabled
}: {
  rows: readonly ComposerMenuRow[]
  onPick: (row: ComposerMenuRow) => void
  onOpenBotChats?: (row: Extract<ComposerMenuRow, { kind: 'bot' }>) => void
  nestedScrollEnabled?: boolean
}): React.JSX.Element {
  return (
    // Paper's menu surface: popover, radius 16, elevation 1 with its ring. The page's layer measures
    // this card's padding, so the scroll stays its first child.
    <View
      testID="native-chat-composer-menu-card"
      className="mx-3 mb-2 shrink overflow-hidden rounded-lg bg-popover py-1.5 shadow-menu"
    >
      <ScrollView
        keyboardShouldPersistTaps="always"
        nestedScrollEnabled={nestedScrollEnabled}
        style={{ maxHeight: COMPOSER_MENU_MAX_HEIGHT }}
      >
        {rows.map((row, index) => {
          const heading = rows[index - 1]?.kind !== row.kind ? HEADINGS[row.kind] : undefined
          return (
            <View key={row.id}>
              {heading ? (
                // A list's section header: sentence case, at the rows' edge.
                <Text variant="footnote" tone="muted" className="px-4 pt-2 pb-1">
                  {heading}
                </Text>
              ) : null}
              {isMentionBotRow(row) ? (
                <MobileNativeChatComposerBotRow
                  row={row}
                  onPick={onPick}
                  onOpenChats={onOpenBotChats}
                />
              ) : (
                <MenuRow row={row} onPick={onPick} />
              )}
            </View>
          )
        })}
      </ScrollView>
    </View>
  )
}

function MenuRow({
  row,
  onPick
}: {
  row: Exclude<ComposerMenuRow, MentionBotRow>
  onPick: (row: ComposerMenuRow) => void
}): React.JSX.Element {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const RowIcon =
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
      onPress={() => onPick(row)}
    >
      {({ pressed }) => (
        <MotionSurface
          // A room member reads like the agent chat's `@` bot rows: a face and its name, not code.
          className={cn(
            'min-h-11 flex-row gap-3 px-4 py-2',
            member && 'items-center',
            unavailable && 'opacity-50'
          )}
          style={pressFillStyle(pressed && !unavailable, colors.fillPressed)}
        >
          {row.kind === 'member' && row.icon ? (
            row.icon
          ) : (
            <Icon icon={RowIcon} size={16} color={colors.mutedForeground} />
          )}
          <View className="min-w-0 flex-1 gap-0.5">
            <View className="flex-row items-baseline gap-1.5">
              <Text variant={member ? 'body' : 'mono'} numberOfLines={1} className="shrink">
                {label}
              </Text>
              {row.kind !== 'file' && row.kind !== 'member' && row.argumentHint ? (
                <Text variant="caption" tone="muted" numberOfLines={1} className="shrink font-mono">
                  {row.argumentHint}
                </Text>
              ) : null}
            </View>
            {description ? (
              <Text variant="caption" tone="muted" numberOfLines={2}>
                {description}
              </Text>
            ) : null}
            {row.kind === 'skill' && row.location ? (
              <Text variant="caption" tone="muted">
                {row.location}
              </Text>
            ) : null}
          </View>
        </MotionSurface>
      )}
    </Pressable>
  )
}
