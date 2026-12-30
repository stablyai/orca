import { errorMessage } from '#shared/errors/error-message'
import { useState } from 'react'
import { Check, X } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { appStoreActions } from '@/store/actions'
import { useTranslate } from '@/i18n/use-translate'
import type { PipelineGateRequest } from '#shared/pipelines/pipeline-gate-request'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'

export function PipelineGateDialog({
  request,
  target
}: {
  request: PipelineGateRequest
  target: RuntimeClientTarget
}) {
  const t = useTranslate()
  const [note, setNote] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const close = appStoreActions.closeModal
  const decide = async (approve: boolean): Promise<void> => {
    setPending(true)
    setError('')
    try {
      await callRuntimeRpc(target, 'pipelines.gate', {
        run: request.runId,
        stage: request.stageId,
        approve,
        ...(note.trim() ? { note: note.trim() } : {})
      })
      close()
    } catch (failure) {
      setError(errorMessage(failure))
    }
    setPending(false)
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) {
          close()
        }
      }}
    >
      <DialogContent scrollable className="max-w-lg" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{t('pipelines.gate.title', 'Continue this pipeline?')}</DialogTitle>
          <DialogDescription>
            {t(
              'pipelines.gate.description',
              'The Run waits here for your decision. Rejecting fails this gate; a fix stage, when declared, receives your note.'
            )}
          </DialogDescription>
        </DialogHeader>
        <p className="break-words text-sm font-medium">
          {request.pipelineName} · {request.stageId}
        </p>
        {request.checks.length > 0 ? (
          <ul className="space-y-1 text-xs">
            {request.checks.map((check) => (
              <li key={check.expression} className="flex items-start gap-2">
                {check.passed ? (
                  <Check className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                ) : (
                  <X className="mt-0.5 size-3.5 shrink-0 text-destructive" aria-hidden />
                )}
                <span className="break-all font-mono">{check.expression}</span>
                <span className="sr-only">
                  {check.passed
                    ? t('pipelines.gate.passed', 'passed')
                    : t('pipelines.gate.failed', 'failed')}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground">
            {t('pipelines.gate.noChecks', 'This gate has no automatic checks.')}
          </p>
        )}
        <Textarea
          value={note}
          disabled={pending}
          maxLength={4096}
          placeholder={t('pipelines.gate.note', 'Note for the fix stage (optional)')}
          aria-label={t('pipelines.gate.note', 'Note for the fix stage (optional)')}
          onChange={(event) => setNote(event.target.value)}
          className="min-h-16"
        />
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="ghost" disabled={pending} onClick={close}>
            {t('pipelines.gate.later', 'Decide later')}
          </Button>
          <Button variant="outline" disabled={pending} onClick={() => void decide(false)}>
            {t('pipelines.gate.reject', 'Reject')}
          </Button>
          <Button disabled={pending} onClick={() => void decide(true)}>
            {t('pipelines.gate.approve', 'Approve')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
