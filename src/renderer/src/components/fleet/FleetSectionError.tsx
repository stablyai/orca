import { useTranslate } from '@/i18n/use-translate'

/** A section the coordinator could not read; the rest of the page still shows. */
export function FleetSectionError({
  error
}: {
  error: string | null | undefined
}): React.JSX.Element | null {
  const t = useTranslate()
  return error ? (
    <p role="alert" className="text-sm text-destructive">
      {t('fleet.page.sectionError', 'Not available: {{reason}}', { reason: error })}
    </p>
  ) : null
}
