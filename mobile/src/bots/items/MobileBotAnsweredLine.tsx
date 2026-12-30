// What was answered here, in its question's place while it can be taken back.
import { Text, View } from 'react-native'
import { LIST_ROW_PADDING } from '../../components/list/ListGroup'
import { cssTransition, MotionView } from '../../components/motion/css-transition'
import { EASE_OUT } from '../../components/motion/sheet-motion-values'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { MobileBotTextButton } from '../core/MobileBotTextButton'

type Undo = (() => boolean) | null

const FADE_MS = 150

/** Fades once the answer has gone; its room stays, so nothing beside it moves. */
export function MobileBotUndoButton({ says, undo }: { says: string; undo: Undo }) {
  const t = useMobileTranslation()
  return (
    <MotionView
      pointerEvents={undo ? 'auto' : 'none'}
      aria-hidden={!undo}
      style={[{ opacity: undo ? 1 : 0 }, cssTransition(['opacity'], FADE_MS, EASE_OUT)]}
    >
      <MobileBotTextButton
        accent
        label={t('bots.access.undo', 'Undo')}
        accessibilityLabel={t('bots.needs.actionFor', '{{action}}: {{title}}', {
          action: t('bots.access.undo', 'Undo'),
          title: says
        })}
        disabled={!undo}
        onPress={() => undo?.()}
      />
    </MotionView>
  )
}

export function MobileBotAnsweredLine({ says, undo }: { says: string; undo: Undo }) {
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={styles.line}>
      <Text style={styles.text} numberOfLines={1}>
        {says}
      </Text>
      <MobileBotUndoButton says={says} undo={undo} />
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  line: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 44,
    paddingLeft: LIST_ROW_PADDING,
    paddingRight: spacing.sm
  },
  text: { ...type.chatRow, flex: 1, color: colors.textSecondary }
}))
