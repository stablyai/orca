// A share link's copy action: the copy icon alone, named for screen readers.
import { Pressable } from 'react-native'
import { useMobileCopyFeedback } from '../../platform/clipboard/use-mobile-copy-feedback'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { pressedStyle, spacing } from '../../theme/mobile-theme'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { CopyIcon } from '../../components/code-presentation/CopyIcon'
import { failToast } from '../../components/feedback/fail-toast'

export function MobileShareLinkCopyButton(props: {
  url: string
  showToast: (message: string) => void
}) {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const { copyText, copiedText, copiedLabel, copyAnnouncement } = useMobileCopyFeedback()
  const copied = copiedText === props.url
  return (
    <>
      {copyAnnouncement}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={copied ? copiedLabel : t('bots.share.copyLink', 'Copy link')}
        hitSlop={8}
        style={({ pressed }) => [{ padding: spacing.xs }, pressed && pressedStyle]}
        onPress={() =>
          void copyText(props.url, () =>
            failToast(props.showToast, t('bots.share.copyFailed', 'Couldn’t copy the link'))
          )
        }
      >
        <CopyIcon copied={copied} size={17} color={colors.textSecondary} />
      </Pressable>
    </>
  )
}
