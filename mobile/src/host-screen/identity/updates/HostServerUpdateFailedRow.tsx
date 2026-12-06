import { useState, type ReactNode } from 'react'
import { Pressable, Text } from 'react-native'
import { ListRow } from '../../../components/list/ListGroup'
import { MobileBotTextButton } from '../../../bots/MobileBotTextButton'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { pressedStyle, type, typography } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'

/**
 * A server update that failed: the translated summary, with the computer's own (untranslated,
 * often technical) reason kept behind Details for anyone who needs it.
 */
export function HostServerUpdateFailedRow(props: {
  title: string
  leading: ReactNode
  /** What the computer or the connection said; empty when it said nothing. */
  reason: string
  online: boolean
  onTryAgain: () => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  return (
    <ListRow
      title={props.title}
      leading={props.leading}
      subtitle={t('host.updates.updateFailed', 'Update failed')}
      subtitleColor={colors.statusRed}
      detail={props.reason ? <FailureDetails reason={props.reason} /> : undefined}
      accessory={
        <MobileBotTextButton
          accent
          label={t('host.updates.tryAgain', 'Try again')}
          disabled={!props.online}
          onPress={props.onTryAgain}
        />
      }
    />
  )
}

function FailureDetails({ reason }: { reason: string }) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const [open, setOpen] = useState(false)
  return (
    <>
      <Pressable
        onPress={() => setOpen(!open)}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        style={({ pressed }) => [styles.toggle, pressed && pressedStyle]}
      >
        <Text style={styles.toggleText}>
          {open ? t('common.hideDetails', 'Hide details') : t('common.details', 'Details')}
        </Text>
      </Pressable>
      {open ? (
        <Text style={styles.reason} selectable>
          {reason}
        </Text>
      ) : null}
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  toggle: { alignSelf: 'flex-start' },
  toggleText: { ...type.buttonCompact, color: colors.textSecondary },
  reason: {
    fontFamily: typography.monoFamily,
    fontSize: 12,
    lineHeight: 17,
    color: colors.textSecondary
  }
}))
