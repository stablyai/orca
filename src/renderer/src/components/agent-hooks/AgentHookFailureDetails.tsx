import { useId, useRef, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { toast } from 'sonner'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { Button } from '@/components/ui/button'
import { useToastHeightChange } from '@/components/ui/toast-height-change'
import { useTranslate } from '@/i18n/use-translate'

/** The raw error behind a failure Orca can't name. */
export function AgentHookFailureDetails({
  text,
  onResize
}: {
  text: string
  onResize: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const detailId = useId()
  const ref = useRef<HTMLDivElement>(null)
  useToastHeightChange(ref, onResize)
  return (
    <div ref={ref} className="mt-1 flex flex-col gap-1.5 pl-6 text-muted-foreground">
      <Button
        type="button"
        variant="disclosure"
        size="xs"
        className="-ml-1.5 self-start"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-controls={detailId}
      >
        {open
          ? t('auto.lib.activateAiVaultStructuredSession.chatOpenHideDetails', 'Hide details')
          : t('auto.lib.activateAiVaultStructuredSession.chatOpenShowDetails', 'Show details')}
        <ChevronRight
          className={`size-3.5 transition-transform motion-reduce:transition-none ${open ? 'rotate-90' : ''}`}
        />
      </Button>
      {open ? (
        <div id={detailId} className="flex items-start gap-2 rounded-md bg-muted py-1 ps-2 pe-1">
          <pre
            role="region"
            aria-label={t('settings.about.status.details', 'Details')}
            tabIndex={0}
            className="scrollbar-sleek max-h-20 min-w-0 flex-1 select-text overflow-auto whitespace-pre-wrap break-words py-0.5 font-mono text-xs leading-relaxed"
          >
            {text}
          </pre>
          <CopyTextButton
            text={text}
            label={t('settings.about.status.copyDetails', 'Copy details')}
            onCopyError={() =>
              toast.error(t('settings.about.status.copyFailed', 'Could not copy details.'))
            }
          />
        </div>
      ) : null}
    </div>
  )
}
