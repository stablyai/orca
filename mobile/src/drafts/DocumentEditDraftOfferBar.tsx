import { Pressable, Text } from 'react-native'
import { ReadFirst } from '../components/bottom-drawer/ReadFirst'
import { usePressOnce } from '../components/bottom-drawer/second-tap-guard'
import { MotionView } from '../components/motion/css-transition'
import { useFadePresence } from '../components/motion/use-fade-presence'
import { intlLocaleFor } from '../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import type { Translate } from '../i18n/mobile-i18n'
import { mobileSessionReviewCommentStylesSheet } from '../source-control/review/review-notes/mobile-session-review-comment-styles'
import { feedback, pressedStyle } from '../theme/mobile-theme'
import { useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import type { DocumentEditDraftOffer } from './use-document-edit-draft'

function savedAtLabel(savedAt: number, intlLocale: string): string {
  const saved = new Date(savedAt)
  const today = saved.toDateString() === new Date().toDateString()
  return new Intl.DateTimeFormat(intlLocale, {
    ...(today ? {} : { month: 'short', day: 'numeric' }),
    hour: 'numeric',
    minute: '2-digit'
  }).format(saved)
}

/** What the offer says: when the edits are from, and whether the computer's file moved on, or closed, since. */
export function documentEditDraftOfferText(
  offer: DocumentEditDraftOffer & { closed?: boolean },
  t: Translate,
  intlLocale: string
): string {
  const time = savedAtLabel(offer.savedAt, intlLocale)
  if (offer.closed) {
    return t(
      'files.unsavedEditsOffer.closedSince',
      'No longer open on your computer. Your edits from {{time}} are only here.',
      { time }
    )
  }
  return offer.baseMatches
    ? t('files.unsavedEditsOffer.unsavedFrom', 'Unsaved edits from {{time}}', { time })
    : t(
        'files.unsavedEditsOffer.changedSince',
        'Changed on your computer since your edits from {{time}}',
        { time }
      )
}

export type DocumentEditDraftCopyFeedback = 'copied' | 'failed'

/** The editor's floating bar while edits from before a kill wait for Restore or Discard. */
export function DocumentEditDraftOfferBar({
  offer,
  bottom,
  onDiscard,
  onRestore,
  onCopy,
  copyFeedback = null
}: {
  offer: DocumentEditDraftOffer
  bottom: number
  onDiscard: () => void
  onRestore: () => void
  onCopy: () => void
  copyFeedback?: DocumentEditDraftCopyFeedback | null
}) {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  // Feedback replaces the status pill rather than the button label so Discard never shifts under the finger.
  const status =
    copyFeedback === 'copied'
      ? t('common.copied', 'Copied')
      : copyFeedback === 'failed'
        ? t('components.sourceCopyButton.couldNotCopy', "Couldn't copy")
        : documentEditDraftOfferText(offer, t, intlLocale)
  const statusColor =
    copyFeedback === 'copied'
      ? colors.statusGreen
      : copyFeedback === 'failed'
        ? colors.statusRed
        : offer.baseMatches
          ? undefined
          : colors.statusAmber
  return (
    <DocumentFloatingBar
      bottom={bottom}
      status={status}
      statusColor={statusColor}
      statusLiveRegion={offer.baseMatches ? undefined : 'polite'}
      quiet={{ label: t('files.unsavedEditsOffer.discard', 'Discard'), onPress: onDiscard }}
      primary={
        offer.baseMatches
          ? {
              id: `restore:${offer.savedAt}`,
              label: t('files.unsavedEditsOffer.restore', 'Restore'),
              onPress: onRestore
            }
          : {
              id: `copy:${offer.savedAt}`,
              label: t('files.unsavedEditsOffer.copyMyEdits', 'Copy my edits'),
              onPress: onCopy
            }
      }
    />
  )
}

const DISABLED = { opacity: feedback.disabledOpacity }

type DocumentFloatingBarAction = { label: string; onPress: () => void; disabled?: boolean }

/** A floating status line over an open editor with a quiet and a primary action. */
export function DocumentFloatingBar({
  bottom,
  status,
  statusColor,
  statusLiveRegion,
  quiet,
  primary
}: {
  bottom: number
  status: string
  statusColor?: string
  statusLiveRegion?: 'none' | 'polite' | 'assertive'
  quiet: DocumentFloatingBarAction
  /** `id` names what it acts on too, where the next draft's bar looks the same. */
  primary: DocumentFloatingBarAction & { id: string }
}) {
  const styles = useThemedStyles(mobileSessionReviewCommentStylesSheet)
  const once = usePressOnce(primary.id)
  // Fades in over the editor rather than landing on it.
  const { motion } = useFadePresence(true)
  return (
    <MotionView
      ref={motion.ref}
      pointerEvents="box-none"
      style={[styles.markdownFloatingBar, { bottom }, motion.style]}
    >
      <Text
        accessibilityLiveRegion={statusLiveRegion}
        style={[styles.markdownFloatingStatus, statusColor ? { color: statusColor } : null]}
        numberOfLines={2}
      >
        {status}
      </Text>
      <ReadFirst style={styles.markdownFloatingActions}>
        <Pressable
          style={({ pressed }) => [
            styles.markdownFloatingButton,
            pressed && pressedStyle,
            quiet.disabled && DISABLED
          ]}
          onPress={once(quiet.onPress)}
          disabled={quiet.disabled}
          accessibilityRole="button"
          accessibilityState={{ disabled: quiet.disabled === true }}
        >
          <Text style={styles.markdownFloatingButtonText}>{quiet.label}</Text>
        </Pressable>
        <Pressable
          style={({ pressed }) => [
            styles.markdownFloatingButton,
            styles.markdownSaveButton,
            pressed && pressedStyle,
            primary.disabled && DISABLED
          ]}
          onPress={once(primary.onPress)}
          disabled={primary.disabled}
          accessibilityRole="button"
          accessibilityState={{ disabled: primary.disabled === true }}
        >
          <Text style={styles.markdownFloatingButtonText}>{primary.label}</Text>
        </Pressable>
      </ReadFirst>
    </MotionView>
  )
}
