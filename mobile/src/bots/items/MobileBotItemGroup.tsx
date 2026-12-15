// One folding group under its "Name N" header, five rows then Show N more / Show fewer; Closed reads more pages.
import { useRef, useState, type ReactNode } from 'react'
import { Text, View } from 'react-native'
import {
  BOT_ITEM_GROUP_ROWS,
  botItemGroupNextStep,
  BOT_ITEM_GROUPS_FOLDED_BY_DEFAULT,
  type BotItemGroupId
} from '../../../../src/shared/bots/bot-item-groups'
import type { BotItem } from '../../../../src/shared/bots/bot-items'
import { botItemGroupName } from '../../../../src/shared/bots/bot-item-status-name'
import { shownRowCount } from '../../../../src/shared/list-overflow'
import {
  ListGroup,
  ListRow,
  SectionHeader,
  LIST_LEADING_INSET
} from '../../components/list/ListGroup'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { radii, spacing, typography } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { MobileBotTextButton } from '../MobileBotTextButton'

export function ItemGroup({
  id,
  items,
  total,
  onMoreClosed,
  isUnseen,
  renderItem,
  onCancelAll
}: {
  id: BotItemGroupId
  items: BotItem[]
  total: number
  onMoreClosed: (() => Promise<unknown>) | null
  /** Changed since its bot's Items were last opened. */
  isUnseen: (item: BotItem) => boolean
  renderItem: (item: BotItem) => ReactNode
  onCancelAll: (() => void) | null
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const [folded, setFolded] = useState(BOT_ITEM_GROUPS_FOLDED_BY_DEFAULT.has(id))
  const [shown, setShown] = useState(BOT_ITEM_GROUP_ROWS)
  const [reading, setReading] = useState(false)
  // Bumped on collapse/Show fewer so an in-flight Closed page read cannot re-expand the group.
  const resetVersion = useRef(0)
  const resetShown = () => {
    resetVersion.current += 1
    setShown(BOT_ITEM_GROUP_ROWS)
  }
  if (total === 0) {
    return null
  }
  const fresh = id === 'closed' ? items.filter(isUnseen) : []
  const listed = Math.min(items.length, shownRowCount(total, shown))
  const more = total - listed
  const canShowFewer = listed > shownRowCount(total, BOT_ITEM_GROUP_ROWS)
  const showMore = async () => {
    const version = resetVersion.current
    const next = botItemGroupNextStep({
      shown,
      step: BOT_ITEM_GROUP_ROWS,
      loaded: items.length,
      total
    })
    if (next.read && onMoreClosed) {
      setReading(true)
      await onMoreClosed().catch(() => {})
      setReading(false)
    }
    if (resetVersion.current === version) {
      setShown(next.shown)
    }
  }
  return (
    <View>
      <SectionHeader
        title={botItemGroupName(id, t)}
        count={total}
        accessibilityLabel={`${botItemGroupName(id, t)} ${total}`}
        variant="prominent"
        expanded={!folded}
        onToggle={() => {
          if (!folded) {
            resetShown()
          }
          setFolded(!folded)
        }}
        action={
          onCancelAll && !folded ? (
            <MobileBotTextButton
              label={t('bots.items.stale.cancelAll', 'Cancel all')}
              onPress={onCancelAll}
            />
          ) : undefined
        }
        trailing={
          fresh.length > 0 && folded ? (
            <View style={styles.fresh}>
              <View style={styles.unseen} />
              <Text style={styles.freshText}>
                {t('bots.items.group.new', '{{count}} new', { count: fresh.length })}
              </Text>
            </View>
          ) : undefined
        }
      />
      {folded ? null : (
        <ListGroup separatorInset={LIST_LEADING_INSET}>
          {[
            ...items.slice(0, listed).map(renderItem),
            ...(more > 0
              ? [
                  <ListRow
                    key="more"
                    title={t('bots.items.group.showMore', 'Show {{count}} more', { count: more })}
                    busy={reading}
                    leading={<View />}
                    onPress={() => void showMore()}
                  />
                ]
              : []),
            ...(canShowFewer
              ? [
                  <ListRow
                    key="fewer"
                    title={t('bots.items.group.showFewer', 'Show fewer')}
                    leading={<View />}
                    onPress={resetShown}
                  />
                ]
              : [])
          ]}
        </ListGroup>
      )}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  unseen: {
    width: 6,
    height: 6,
    borderRadius: radii.pill,
    backgroundColor: colors.textPrimary
  },
  fresh: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  freshText: { fontSize: typography.metaSize, color: colors.textPrimary }
}))
