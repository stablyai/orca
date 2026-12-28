// Older activity that didn't load, as a card in the list: outlined where comments are filled, so it isn't
// taken for one. The border takes a point of the padding, so both are the same size.
import { useEffect, useState } from 'react'
import { Text, View } from 'react-native'
import { CircleAlert } from 'lucide-react-native'
import {
  createBotItemSendingCueHook,
  RETRY_CUE_DELAY_MS
} from '../../../../src/shared/bots/items/bot-item-pending-comment-row'
import { LoadingSpinner } from '../../components/feedback/LoadingSpinner'
import { LIST_ROW_PADDING } from '../../components/list/ListGroup'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { MobileBotTextButton } from '../core/MobileBotTextButton'

const ICON = 20

export function MobileBotItemEarlierFailed({
  retrying,
  onRetry
}: {
  retrying: boolean
  onRetry: () => void
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={styles.card} accessibilityRole="alert">
      <View style={styles.icon}>{retrying ? <RetryingIcon /> : <FailedIcon />}</View>
      <Text style={styles.title}>
        {t('bots.items.view.earlierFailed', 'Couldn’t load earlier activity')}
      </Text>
      <View style={styles.retry}>
        <MobileBotTextButton
          label={t('bots.items.retry', 'Retry')}
          accent
          disabled={retrying}
          onPress={onRetry}
        />
      </View>
    </View>
  )
}

function FailedIcon() {
  return <CircleAlert size={ICON} color={useMobileColors().statusRed} />
}

const useRetryCue = createBotItemSendingCueHook({ useEffect, useState })

function RetryingIcon() {
  const colors = useMobileColors()
  const [showAt] = useState(() => Date.now() + RETRY_CUE_DELAY_MS)
  return useRetryCue(showAt) ? (
    <LoadingSpinner size={ICON} color={colors.textMuted} />
  ) : (
    <FailedIcon />
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginVertical: spacing.xsm,
    paddingVertical: spacing.md - 1,
    paddingHorizontal: LIST_ROW_PADDING - 1,
    borderWidth: 1,
    borderColor: colors.statusRedBorder,
    borderRadius: radii.surface
  },
  icon: { width: 24, height: 24, alignItems: 'center', justifyContent: 'center' },
  title: {
    ...type.rowTitle,
    flex: 1,
    minWidth: 0,
    fontWeight: '500',
    color: colors.textPrimary
  },
  // Its own height and side padding stay out of the card's.
  retry: { marginVertical: -spacing.xs, marginRight: -spacing.xs }
}))
