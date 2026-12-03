import { useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import type { WorkflowPreviewResult } from '../../../../shared/pipelines/v3/workflow-preview'

export function PipelineWorkflowPublish({
  busy,
  error,
  canPublish,
  preview,
  onPublish
}: {
  busy: boolean
  error: string
  canPublish: boolean
  preview: WorkflowPreviewResult
  onPublish: () => void
}) {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const label = t('pipelines.publish', 'Publish version')
  return (
    <>
      <Button disabled={busy || !canPublish} onClick={() => setOpen(true)}>
        {label}
      </Button>
      <Dialog
        open={open}
        onOpenChange={(open) => {
          if (!busy) {
            setOpen(open)
          }
        }}
      >
        <DialogContent surface="security" scrollable>
          <DialogHeader>
            <DialogTitle>{label}</DialogTitle>
            <DialogDescription>
              {t(
                'pipelines.workflow.publishDescription',
                'Publish the exact saved revision and digest in this preview.'
              )}
            </DialogDescription>
          </DialogHeader>
          {preview.commands && (
            <div className="space-y-2 text-sm">
              <p>
                {t(
                  'pipelines.command.publishScope',
                  'This authorizes the exact pinned commands for future runs with your host user’s permissions.'
                )}
              </p>
              <p className="break-all font-mono text-xs">{preview.receipt.compiledDigest}</p>
              <pre className="max-h-60 overflow-auto scrollbar-sleek whitespace-pre-wrap break-all rounded-md border p-2 font-mono text-xs">
                {JSON.stringify(preview.commands, null, 2)}
              </pre>
            </div>
          )}
          {error && (
            <p role="alert" className="break-words text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button variant="ghost" disabled={busy} onClick={() => setOpen(false)}>
              {t('pipelines.cancel', 'Cancel')}
            </Button>
            <Button disabled={busy || !canPublish} onClick={onPublish}>
              {label}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
