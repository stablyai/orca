import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Collapse } from '@/components/ui/collapse'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'

type EmulatorPaneNoticeProps = {
  error: string | null
  repairing: boolean
  /** Set while Device Hub blocks input; the action asks before it restarts anything. */
  onRepairInput?: () => void
}

/** The strip under the toolbar: what went wrong, and the repair when there is one. */
export function EmulatorPaneNotice({ error, repairing, onRepairInput }: EmulatorPaneNoticeProps) {
  const t = useTranslate()
  const visible = repairing || Boolean(error)
  const [lastVisible, setLastVisible] = useState<{ repairing: boolean; error: string | null }>(
    () => ({ repairing, error })
  )
  if (visible && (lastVisible.repairing !== repairing || lastVisible.error !== error)) {
    setLastVisible({ repairing, error })
  }
  const displayed = visible ? { repairing, error } : lastVisible

  return (
    <Collapse open={visible} className="shrink-0">
      {displayed.repairing ? (
        <div
          role="status"
          className="flex items-center gap-2 border-b border-border px-3 py-2 text-xs text-muted-foreground"
        >
          <LoadingSpinner className="size-3.5" />
          {t('emulator.repair.working', 'Repairing input and reconnecting…')}
        </div>
      ) : displayed.error ? (
        <div
          data-emulator-error=""
          className="flex items-center gap-3 border-b border-border bg-destructive/10 px-3 py-2 text-xs"
        >
          <span className="min-w-0 flex-1 whitespace-pre-line text-destructive wrap-anywhere">
            {displayed.error}
          </span>
          {onRepairInput ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              className="shrink-0"
              onClick={onRepairInput}
            >
              {t('emulator.repair.open', 'Repair input…')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </Collapse>
  )
}
