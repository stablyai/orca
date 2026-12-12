import type { PerforceStatusResult } from '../../../../../shared/perforce/perforce-types'
import { useTranslate } from '@/i18n/use-translate'

/** Says why the unopened sections are missing: the first scan is running or failed, or a sparse stream skips it. */
export function PerforceUnopenedNote({ status }: { status: PerforceStatusResult }) {
  const t = useTranslate()
  if (!status.unopenedPending && !status.unopenedSkipped && !status.unopenedFailed) {
    return null
  }
  return (
    <div className="px-2 py-1 text-xs text-muted-foreground">
      {status.unopenedSkipped
        ? t(
            'perforce.ui.sparseStreamOpenedOnly',
            'Sparse stream: only opened files are listed. Open files for edit before changing them.'
          )
        : status.unopenedFailed
          ? t(
              'perforce.ui.unopenedScanFailed',
              'Could not scan for files changed but not opened. Only opened files are listed; refresh to try again.'
            )
          : t('perforce.ui.scanningUnopened', 'Scanning for files changed but not opened…')}
    </div>
  )
}
