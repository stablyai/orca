import type React from 'react'
import { toast } from 'sonner'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { useTranslate } from '@/i18n/use-translate'

export function UpdateStatusDetails({
  text,
  prose = false
}: {
  text: string
  /** Written guidance wraps in the UI font; raw errors keep their lines in monospace. */
  prose?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="mt-2 ms-[2.875rem] flex items-start gap-2 rounded-md bg-muted/50 py-1.5 ps-2.5 pe-1 @max-xs/about-status:ms-0">
      <pre
        role="region"
        aria-label={t('settings.about.status.details', 'Details')}
        tabIndex={0}
        className={
          prose
            ? 'max-h-24 min-w-0 flex-1 overflow-auto whitespace-pre-wrap break-words py-0.5 font-sans text-xs text-muted-foreground scrollbar-sleek'
            : 'max-h-24 min-w-0 flex-1 overflow-auto whitespace-pre py-0.5 font-mono text-xs text-muted-foreground scrollbar-sleek'
        }
      >
        {text}
      </pre>
      <CopyTextButton
        text={text}
        variant="ghost-muted"
        label={t('settings.about.status.copyDetails', 'Copy details')}
        onCopyError={() =>
          toast.error(t('settings.about.status.copyFailed', 'Could not copy details.'))
        }
      />
    </div>
  )
}
