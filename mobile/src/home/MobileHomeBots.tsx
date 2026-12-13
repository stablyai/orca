import { memo, useMemo } from 'react'
import { View } from 'react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { HomeBotRow } from './bots/home-bot-rows'
import { MobileHomeBotRows } from './bots/MobileHomeBotRow'
import { useMobileBotFavorites } from '../bots/mobile-bot-favorites'
import { favoriteBotRows } from '../bots/mobile-bot-favorite-rows'
import { homeListStylesSheet } from './home-list-styles'
import { MobileHomeSectionHeading } from './MobileHomeSectionHeading'
import { useThemedStyles } from '../theme/themed-styles'

// As many as Active shows; the Bots tab has the rest.
const BOT_ROWS_SHOWN = 3

/** Feed's first section keeps favorites first, then bots that need you and recent bots. */
export const MobileHomeBots = memo(function MobileHomeBots(props: {
  rows: readonly HomeBotRow[]
  onOpen: (row: HomeBotRow, paneKey?: string) => void
  onSeeAll: () => void
}) {
  const t = useMobileTranslation()
  const homeListStyles = useThemedStyles(homeListStylesSheet)
  const hosts = useMemo(() => [...new Set(props.rows.map((row) => row.pairedHostId))], [props.rows])
  const { keys } = useMobileBotFavorites(hosts)
  const shown = useMemo(
    () =>
      favoriteBotRows(
        props.rows,
        { keys, only: false },
        false,
        (row) => row.key,
        (row) => row.needsYou > 0
      ).rows.slice(0, BOT_ROWS_SHOWN),
    [props.rows, keys]
  )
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
  if (props.rows.length === 0) {
    return null
  }
  const more = props.rows.length > BOT_ROWS_SHOWN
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
        <MobileHomeBotRows rows={shown} grouped nameComputer={named} onOpen={props.onOpen} />
      </View>
    </>
  )
})
