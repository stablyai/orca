// Top-of-item Deliverables section on mobile for completed items, mirroring desktop before Activity.
import { useMemo, useState } from 'react'
import { Text, View } from 'react-native'
import { FileText, Globe } from 'lucide-react-native'
import {
  BOT_ITEM_DELIVERABLES_MOBILE_PREVIEW,
  botItemDeliverables
} from '#shared/bots/items/bot-item-deliverables'
import type { BotItem, BotItemEvent } from '#shared/bots/items/bot-items'
import { nativeChatFileLinkBadge } from '#shared/native-chat/file-access/file-link-kind'
import {
  LIST_LEADING_INSET,
  ListGroup,
  ListRow,
  SectionHeader
} from '../../components/list/ListGroup'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

const ICON = 15

export function MobileBotItemDeliverables({
  item,
  events,
  onOpenLinkFile,
  onOpenAttachmentFile
}: {
  item: BotItem
  events: readonly BotItemEvent[]
  /** Opens a linked file confined to the bot's folder. */
  onOpenLinkFile: (path: string) => void
  /** Opens a comment `--file` attachment via the attachment store route. */
  onOpenAttachmentFile: (path: string) => void
}): React.JSX.Element | null {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const [expanded, setExpanded] = useState(false)
  const fallbackName = t('components.native-chat.composer.pastedTextLabel', 'Pasted text')
  const deliverables = useMemo(
    () => (item.status === 'done' ? botItemDeliverables(item.links, events, fallbackName) : []),
    [events, fallbackName, item.links, item.status]
  )
  if (deliverables.length === 0) {
    return null
  }
  const hasOverflow = deliverables.length > BOT_ITEM_DELIVERABLES_MOBILE_PREVIEW
  const visible =
    hasOverflow && !expanded
      ? deliverables.slice(0, BOT_ITEM_DELIVERABLES_MOBILE_PREVIEW)
      : deliverables
  return (
    <>
      <SectionHeader
        title={t('bots.items.deliverables.heading', 'Deliverables')}
        count={deliverables.length}
      />
      <ListGroup separatorInset={LIST_LEADING_INSET}>
        {visible.map((entry, index) => {
          const badge = nativeChatFileLinkBadge(entry.kind)
          const Icon = entry.kind === 'html' ? Globe : FileText
          return (
            <ListRow
              key={entry.key}
              emphasis="content"
              compactText
              title={entry.name}
              leading={<Icon size={ICON} color={colors.textMuted} />}
              accessory={
                <View style={styles.accessory}>
                  {badge ? (
                    <View style={styles.badge}>
                      <Text style={styles.badgeText}>{badge}</Text>
                    </View>
                  ) : null}
                  {index === 0 ? (
                    <Text style={styles.openLabel}>
                      {t('bots.items.deliverables.open', 'Open')}
                    </Text>
                  ) : null}
                </View>
              }
              navigates
              accessibilityLabel={badge ? `${entry.name}, ${badge}` : entry.name}
              onPress={() =>
                entry.source === 'attachment'
                  ? onOpenAttachmentFile(entry.path)
                  : onOpenLinkFile(entry.path)
              }
            />
          )
        })}
        {hasOverflow ? (
          <ListRow
            emphasis="content"
            compactText
            title={
              expanded
                ? t('bots.items.comment.showLess', 'Show less')
                : t('pullRequest.screens.allCount', 'All {{count}}', {
                    count: deliverables.length
                  })
            }
            leading={<View />}
            accent
            onPress={() => setExpanded((prev) => !prev)}
          />
        ) : null}
      </ListGroup>
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  accessory: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  badge: {
    borderRadius: radii.mark,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgRaised,
    paddingHorizontal: spacing.xsm,
    paddingVertical: 1
  },
  badgeText: { ...type.meta, color: colors.textMuted, fontWeight: '500' },
  openLabel: { ...type.footnote, color: colors.textPrimary, fontWeight: '600' }
}))
