// The Chats list's rows on the phone, an automation's older runs behind one line under its newest.
import { Fragment, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { ChevronDown } from 'lucide-react-native'
import { DisclosureChevron } from '../../components/list/DisclosureChevron'
import {
  LIST_LEADING_INSET,
  LIST_ROW_PADDING,
  ListGroup,
  SectionHeader
} from '../../components/list/ListGroup'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { pressedStyle, spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import {
  botChatOlderRunsLabel,
  botChatRunKeys,
  type BotChatSearchHit
} from '../../../../src/shared/bots/chat-tree/bot-chat-tree-view'

type RowsProps = {
  hits: readonly BotChatSearchHit[]
  renderHit: (hit: BotChatSearchHit, underNewerRun: boolean) => React.ReactNode
}

/** The Pinned group above the list; nothing while no chat is pinned. */
export function MobileBotPinnedChats({ counted, ...rows }: RowsProps & { counted: boolean }) {
  const t = useMobileTranslation()
  const count = rows.hits.length
  return count > 0 ? (
    <>
      <SectionHeader title={t('bots.chats.pinned', 'Pinned')} count={counted ? count : undefined} />
      <MobileBotChatRunRows {...rows} />
    </>
  ) : null
}

export function MobileBotChatRunRows({ hits, renderHit }: RowsProps) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const [openRuns, setOpenRuns] = useState<ReadonlySet<string>>(() => new Set())
  const [keysOf] = useState(botChatRunKeys)
  const keys = keysOf(hits)
  const rows = hits.map((hit) => {
    const { chat, olderRuns } = hit
    if (!olderRuns) {
      return <Fragment key={chat.chatId}>{renderHit(hit, false)}</Fragment>
    }
    const key = keys.get(chat.chatId) ?? chat.chatId
    const open = openRuns.has(key)
    const label = botChatOlderRunsLabel(t, olderRuns.chats.length)
    const unread = !open && olderRuns.unread
    return (
      <Fragment key={key}>
        {renderHit(hit, false)}
        <Pressable
          style={({ pressed }) => [styles.line, pressed && pressedStyle]}
          hitSlop={{ bottom: 4 }}
          accessibilityRole="button"
          aria-expanded={open}
          accessibilityLabel={unread ? `${label}, ${t('bots.chats.unread', 'Unread')}` : label}
          onPress={() =>
            setOpenRuns(
              new Set(open ? [...openRuns].filter((id) => id !== key) : [...openRuns, key])
            )
          }
        >
          <Text style={[styles.label, unread && styles.labelUnread]}>{label}</Text>
          <DisclosureChevron expanded={open} collapsedDeg={-90} expandedDeg={0}>
            <ChevronDown size={14} color={colors.textMuted} />
          </DisclosureChevron>
        </Pressable>
        {open ? (
          <View style={styles.runs}>
            {olderRuns.chats.map((run) => renderHit({ chat: run, matches: null }, true))}
          </View>
        ) : null}
      </Fragment>
    )
  })
  return <ListGroup>{rows}</ListGroup>
}

const stylesSheet = themedStyleSheet((colors) => ({
  line: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    minHeight: 36,
    marginTop: -spacing.sm,
    paddingLeft: LIST_LEADING_INSET,
    paddingRight: LIST_ROW_PADDING
  },
  label: { fontSize: 13, color: colors.textMuted, flexShrink: 1 },
  labelUnread: { fontWeight: '600', color: colors.textPrimary },
  runs: { paddingLeft: 10, paddingBottom: spacing.sm }
}))
