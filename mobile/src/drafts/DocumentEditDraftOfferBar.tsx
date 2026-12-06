import { useFadePresence } from '../components/motion/use-fade-presence'
import { intlLocaleFor } from '../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import type { Translate } from '../i18n/mobile-i18n'
import { Button } from '../ui/components/Button'
import { Text } from '../ui/components/Text'
import { MotionSurface, View } from '../ui/primitives'
import { useUiColors } from '../ui/theme/use-ui-colors'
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

/** What the offer says: when the edits are from, and whether the desktop file moved on since. */
export function documentEditDraftOfferText(
  offer: DocumentEditDraftOffer,
  t: Translate,
  intlLocale: string
): string {
  const time = savedAtLabel(offer.savedAt, intlLocale)
  return offer.baseMatches
    ? t('files.unsavedEditsOffer.unsavedFrom', 'Unsaved edits from {{time}}', { time })
    : t(
        'files.unsavedEditsOffer.changedSince',
        'Changed on desktop since your edits from {{time}}',
        { time }
      )
}

/** The editor's floating bar while edits from before a kill wait for Restore or Discard. */
export function DocumentEditDraftOfferBar({
  offer,
  bottom,
  onDiscard,
  onRestore,
  onCopy
}: {
  offer: DocumentEditDraftOffer
  bottom: number
  onDiscard: () => void
  onRestore: () => void
  onCopy: () => void
}) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  return (
    <DocumentFloatingBar
      bottom={bottom}
      status={documentEditDraftOfferText(offer, t, intlLocale)}
      statusColor={offer.baseMatches ? undefined : colors.warningText}
      quiet={{ label: t('files.unsavedEditsOffer.discard', 'Discard'), onPress: onDiscard }}
      primary={
        offer.baseMatches
          ? { label: t('files.unsavedEditsOffer.restore', 'Restore'), onPress: onRestore }
          : { label: t('files.unsavedEditsOffer.copyMyEdits', 'Copy my edits'), onPress: onCopy }
      }
    />
  )
}

type DocumentFloatingBarAction = { label: string; onPress: () => void; disabled?: boolean }

/** A floating status line over an open editor with a quiet and a primary action. */
export function DocumentFloatingBar({
  bottom,
  status,
  statusColor,
  quiet,
  primary
}: {
  bottom: number
  status: string
  statusColor?: string
  quiet: DocumentFloatingBarAction
  primary: DocumentFloatingBarAction
}) {
  // Fades in over the editor rather than landing on it.
  const { motion } = useFadePresence(true)
  return (
    <MotionSurface
      ref={motion.ref}
      pointerEvents="box-none"
      className="absolute right-3 left-3 items-end gap-1"
      style={[{ bottom }, motion.style]}
    >
      {/* A floating status line: Paper's popover with its menu elevation. */}
      <View className="max-w-full self-end overflow-hidden rounded-full bg-popover px-3 py-1 shadow-menu">
        <Text
          variant="caption"
          tone={statusColor ? 'inherit' : 'muted'}
          style={statusColor ? { color: statusColor } : undefined}
          numberOfLines={2}
        >
          {status}
        </Text>
      </View>
      <View className="flex-row flex-wrap justify-end gap-2">
        <Button
          label={quiet.label}
          variant="secondary"
          size="sm"
          disabled={quiet.disabled}
          onPress={quiet.onPress}
        />
        <Button
          label={primary.label}
          size="sm"
          disabled={primary.disabled}
          onPress={primary.onPress}
        />
      </View>
    </MotionSurface>
  )
}
