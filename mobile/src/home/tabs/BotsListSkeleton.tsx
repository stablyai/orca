import { View } from 'react-native'
import { NEEDS_YOU_PREVIEW_CAP } from '../bots/needs-you-preview'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useSystemTextScale } from '../../theme/use-system-text-scale'
import { usePreviewLayout } from '../feed-preview-layout'
import { FeedSkeletonRows } from './FeedSkeletonRows'

const ROWS = 7
const ROW_MIN_HEIGHT = 62
const VIEW_ALL_HEIGHT = 44

/** The Bots tab's list in grey, as it last settled: Needs you with its rows when it had any, then the rest. */
export function BotsListSkeleton() {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const textScale = useSystemTextScale()
  const { botsAsking = 0 } = usePreviewLayout(false)
  const asking = Math.min(botsAsking, NEEDS_YOU_PREVIEW_CAP)
  const heading = type.sectionHeaderProminent.lineHeight * textScale
  const row = Math.max(
    ROW_MIN_HEIGHT,
    spacing.sm * 2 +
      spacing.xxs +
      (type.rowTitle.lineHeight + type.rowSubtitle.lineHeight) * textScale
  )
  const rows = (count: number) => (
    <FeedSkeletonRows
      kind="bots"
      heights={Array.from({ length: count }, () => row)}
      plain
      revealed
      pulse={false}
    />
  )
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={t('home.bots.loading', 'Loading bots…')}
    >
      {asking > 0 ? (
        <>
          <View
            style={[
              styles.heading,
              botsAsking > asking
                ? { height: Math.max(VIEW_ALL_HEIGHT, heading) }
                : { height: heading + spacing.xs + spacing.xsm }
            ]}
          >
            <View style={[styles.bar, styles.needsYou]} />
          </View>
          {rows(asking)}
          <View style={[styles.heading, { height: heading + spacing.xsm, marginTop: spacing.lg }]}>
            <View style={[styles.bar, styles.allBots]} />
          </View>
        </>
      ) : null}
      {rows(ROWS - asking)}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  heading: { justifyContent: 'center', paddingHorizontal: spacing.lg },
  bar: { height: 14, borderRadius: 7, backgroundColor: colors.translucentFill },
  needsYou: { width: 112 },
  allBots: { width: 72 }
}))
