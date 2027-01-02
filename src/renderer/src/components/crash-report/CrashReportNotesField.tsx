import { useIntlLocale } from '@/i18n/use-translate'
import { MAX_USER_NOTES_LENGTH } from '#shared/crash-reporting/crash-reporting'

export function CrashReportNotesField({
  notes,
  onNotesChange,
  placeholder
}: {
  notes: string
  onNotesChange: (notes: string) => void
  placeholder: string
}): React.JSX.Element {
  const intlLocale = useIntlLocale()
  return (
    <div className="grid gap-1">
      <textarea
        value={notes}
        onChange={(event) => onNotesChange(event.target.value)}
        rows={3}
        // Keep the UI and formatter on the same input budget.
        maxLength={MAX_USER_NOTES_LENGTH}
        aria-label={placeholder}
        placeholder={placeholder}
        className="min-h-16 w-full rounded-md border border-input bg-background px-3 py-2 text-[13px] outline-none ring-offset-background placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
      />
      {/* Why only near the limit: the count matters once typing can be cut off. */}
      {notes.length > MAX_USER_NOTES_LENGTH * 0.8 ? (
        <div aria-hidden="true" className="text-right text-xs tabular-nums text-muted-foreground">
          {notes.length.toLocaleString(intlLocale)} /{' '}
          {MAX_USER_NOTES_LENGTH.toLocaleString(intlLocale)}
        </div>
      ) : null}
    </div>
  )
}
