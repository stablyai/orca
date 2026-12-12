import { Pin, PinOff } from 'lucide-react-native'
import { memo, useCallback, useMemo, useState } from 'react'
import { View } from 'react-native'
import { ActionSheetModal } from '../components/sheets/ActionSheetModal'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { triggerMediumImpact, triggerSelection } from '../platform/haptics/haptics'
import {
  homeBotOrderKey,
  selectFeedHomeBotRows,
  setHomeBotPinned,
  useHomeBotOrder
} from './bots/home-bot-order'
import type { HomeBotRow } from './bots/home-bot-rows'
import { retryHomeBotOrderAction } from './bots/home-bot-order-actions'
import { MobileHomeBotRows } from './bots/MobileHomeBotRow'
import { homeListStylesSheet } from './home-list-styles'
import { MobileHomeSectionHeading } from './MobileHomeSectionHeading'
import { useThemedStyles } from '../theme/themed-styles'

// As many as Active shows; the Bots tab has the rest.
const BOT_ROWS_SHOWN = 3

/** Feed's first section: pinned bots first, then custom/recent order; hidden when none can be listed. */
export const MobileHomeBots = memo(function MobileHomeBots(props: {
  rows: readonly HomeBotRow[]
  onOpen: (row: HomeBotRow, paneKey?: string) => void
  onSeeAll: () => void
}) {
  const t = useMobileTranslation()
  const homeListStyles = useThemedStyles(homeListStylesSheet)
  const order = useHomeBotOrder(props.rows)
  const [actionRow, setActionRow] = useState<HomeBotRow | null>(null)
  const {
    shownRows: shown,
    pinnedKeys,
    hasMore: more
  } = useMemo(() => selectFeedHomeBotRows(props.rows, order, BOT_ROWS_SHOWN), [props.rows, order])
  // Only rows that would read the same name their computer; the Bots tab groups by computer.
  const named = useMemo(
    () =>
      new Set(
        shown
          .filter((row) =>
            shown.some((other) => other.title === row.title && other.placeKey !== row.placeKey)
          )
          .map((row) => row.key)
      ),
    [shown]
  )
  const handleTogglePin = useCallback(
    (row: HomeBotRow, pinned: boolean) => {
      const key = homeBotOrderKey(row)
      void retryHomeBotOrderAction(() => setHomeBotPinned(key, pinned), t)
    },
    [t]
  )
  const handleLongPress = useCallback((row: HomeBotRow) => {
    triggerMediumImpact()
    setActionRow(row)
  }, [])
  if (props.rows.length === 0) {
    return null
  }
  const actionRowPinned = actionRow !== null && pinnedKeys.has(actionRow.key)
  return (
    <>
      <MobileHomeSectionHeading
        flush
        title={t('bots.section.title', 'Bots')}
        count={props.rows.length}
        aside={more ? t('home.bots.seeAll', 'See all bots') : undefined}
        onAsidePress={more ? props.onSeeAll : undefined}
        first
      />
      <View style={homeListStyles.group}>
        <MobileHomeBotRows
          rows={shown}
          grouped
          nameComputer={named}
          pinnedKeys={pinnedKeys}
          showPinMark
          onOpen={props.onOpen}
          onLongPress={handleLongPress}
          onTogglePin={handleTogglePin}
        />
      </View>
      <ActionSheetModal
        visible={actionRow !== null}
        title={actionRow?.title}
        actions={
          actionRow
            ? [
                {
                  id: 'toggle-pin',
                  label: actionRowPinned
                    ? t('hostScreen.hostScreenOverlays.unpin', 'Unpin')
                    : t('hostScreen.hostScreenOverlays.pin', 'Pin'),
                  icon: actionRowPinned ? PinOff : Pin,
                  onPress: () => {
                    triggerSelection()
                    void retryHomeBotOrderAction(
                      () => setHomeBotPinned(homeBotOrderKey(actionRow), !actionRowPinned),
                      t
                    )
                    setActionRow(null)
                  }
                }
              ]
            : []
        }
        onClose={() => setActionRow(null)}
      />
    </>
  )
})
