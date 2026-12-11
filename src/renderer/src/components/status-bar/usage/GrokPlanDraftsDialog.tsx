import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { GrokPlanDraftPage } from '../../../../../shared/bots/grok-intake'

export function GrokPlanDraftsDialog({
  target,
  onClose
}: {
  target: RuntimeClientTarget
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [before, setBefore] = useState<number>()
  const [page, setPage] = useState<GrokPlanDraftPage>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let active = true
    void callRuntimeRpc<GrokPlanDraftPage>(target, 'webhooks.grokDrafts', { before }).then(
      (result) => {
        if (active) {
          setPage(result)
        }
      },
      () => {
        if (active) {
          setFailed(true)
        }
      }
    )
    return () => {
      active = false
    }
  }, [target, before])

  function goTo(cursor?: number): void {
    setFailed(false)
    setPage(undefined)
    setBefore(cursor)
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          onClose()
        }
      }}
    >
      <DialogContent aria-describedby={undefined}>
        <DialogTitle>{t('grokIntake.drafts', 'Grok plan drafts')}</DialogTitle>
        {failed ? (
          <p role="alert">{t('grokIntake.loadError', 'Could not load')}</p>
        ) : !page ? (
          <p role="status">{t('grokIntake.loading', 'Loading…')}</p>
        ) : page.drafts.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {t('grokIntake.emptyDrafts', 'No drafts yet')}
          </p>
        ) : (
          <ul className="scrollbar-sleek max-h-[55vh] divide-y divide-border overflow-y-auto">
            {page.drafts.map((draft) => (
              <li key={draft.request_id} className="space-y-1 py-3 text-sm wrap-anywhere">
                <p className="text-xs text-muted-foreground">
                  {t('grokIntake.pendingApproval', 'Awaiting owner approval (draft)')}
                </p>
                <details>
                  <summary className="cursor-pointer font-medium">{draft.title}</summary>
                  <p className="mt-2 whitespace-pre-wrap">{draft.details}</p>
                </details>
                <p className="whitespace-pre-wrap">{draft.summary}</p>
                {draft.priority !== undefined ? (
                  <p className="text-xs text-muted-foreground">
                    {t('grokIntake.priority', 'Priority {{priority}}', {
                      priority: String(draft.priority)
                    })}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {before !== undefined || page?.nextCursor != null ? (
          <div className="flex justify-end gap-2">
            {before !== undefined ? (
              <Button variant="outline" onClick={() => goTo()}>
                {t('grokIntake.newest', 'Newest')}
              </Button>
            ) : null}
            {page?.nextCursor != null ? (
              <Button variant="outline" onClick={() => goTo(page.nextCursor ?? undefined)}>
                {t('grokIntake.older', 'Older')}
              </Button>
            ) : null}
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
