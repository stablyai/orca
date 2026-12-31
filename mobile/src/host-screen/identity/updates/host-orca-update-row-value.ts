import type { Translate } from '../../../i18n/mobile-i18n'
import type { MobilePalette } from '../../../theme/mobile-theme'
import type { HostOrcaUpdate } from './host-orca-update'

/** What the row that opens the update sheet says on its right, so hiding the sheet loses nothing. */
export function hostOrcaUpdateRowValue(
  { entry, snapshot, busy }: HostOrcaUpdate,
  t: Translate,
  colors: MobilePalette
): { value: string; valueColor: string } {
  const quiet = (value: string) => ({ value, valueColor: colors.textSecondary })
  const percent = (progress: number) =>
    quiet(t('host.updates.percent', '{{percent}}%', { percent: Math.round(progress) }))
  if (entry?.phase === 'downloading') {
    return percent(entry.progress ?? 0)
  }
  if (!entry && snapshot?.status.state === 'downloading') {
    return percent(snapshot.status.percent)
  }
  if (busy) {
    return quiet(t('host.updates.updating', 'Updating…'))
  }
  if (entry?.phase === 'failed') {
    return {
      value: t('host.updates.couldntUpdate', 'Couldn’t update'),
      valueColor: colors.statusRed
    }
  }
  return { value: t('host.updates.update', 'Update'), valueColor: colors.accentBlue }
}
