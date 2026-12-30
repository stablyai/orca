import { errorMessage } from '#shared/errors/error-message'
import { useState } from 'react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { appStoreActions } from '@/store/actions'
import { useTranslate } from '@/i18n/use-translate'
import type { RuntimeClientEvent } from '#shared/remote-runtime/session-graph/runtime-client-events'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'

export type PipelineTrustRequest = Extract<RuntimeClientEvent, { type: 'pipelineTrustRequested' }>

export function PipelineTrustDialog({
  request,
  target
}: {
  request: PipelineTrustRequest
  target: RuntimeClientTarget
}) {
  const t = useTranslate()
  const [fullAccess, setFullAccess] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const { definition } = request
  const elevated = definition.stages.filter(
    (stage) =>
      stage.type === 'agent' && (stage.permission === 'full-access' || stage.permission === 'auto')
  )
  const close = appStoreActions.closeModal
  const approve = async (): Promise<void> => {
    setPending(true)
    setError('')
    try {
      await callRuntimeRpc(target, 'pipelines.approve', {
        repo: request.repo,
        id: request.pipelineId,
        hash: request.hash,
        fullAccess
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
      <DialogContent surface="security" scrollable className="max-w-lg" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{t('pipelines.trust.title', 'Trust this pipeline version?')}</DialogTitle>
          <DialogDescription>
            {t(
              'pipelines.trust.description',
              'Review the commands and agent permissions before approving. Approval applies to this content hash only. Run the pipeline again after approval.'
            )}
          </DialogDescription>
        </DialogHeader>
        <p className="break-words text-sm font-medium">{definition.name}</p>
        {Object.keys(definition.inputs ?? {}).length > 0 && (
          <div className="space-y-1 text-xs">
            <p className="text-muted-foreground">
              {t(
                'pipelines.trust.inputs',
                'Inputs fill agent prompts as text. A run can replace these defaults.'
              )}
            </p>
            <ul className="space-y-0.5 font-mono">
              {Object.entries(definition.inputs ?? {}).map(([key, input]) => (
                <li key={key} className="break-words">
                  {key} ({input.type}): {input.default === undefined ? '—' : String(input.default)}
                </li>
              ))}
            </ul>
          </div>
        )}
        <ol className="space-y-3 text-xs">
          {definition.stages.map((stage) => (
            <li key={stage.id} className="space-y-1">
              <div className="font-medium break-words">
                {stage.name ?? stage.id} · {stage.type}
              </div>
              {stage.type === 'agent' && (
                <>
                  <p className="break-words text-muted-foreground">
                    {stage.agent} · {stage.model} · {stage.effort} · {stage.worktree}
                  </p>
                  <p
                    className={
                      stage.permission === 'full-access' || stage.permission === 'auto'
                        ? 'font-semibold text-foreground'
                        : 'text-muted-foreground'
                    }
                  >
                    {t('pipelines.trust.permission', 'Permission')}: {stage.permission}
                  </p>
                  <p className="break-words text-muted-foreground">
                    {t('pipelines.trust.resources', 'Skill / account')}: {stage.skill ?? '—'} /{' '}
                    {stage.account ?? '—'}
                  </p>
                  <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-words rounded-md border bg-muted p-2 font-mono text-xs scrollbar-sleek">
                    {stage.prompt}
                  </pre>
                </>
              )}
              {stage.type === 'command' && (
                <>
                  <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-words rounded-md border bg-muted p-2 font-mono text-xs scrollbar-sleek">
                    {stage.run}
                  </pre>
                  <p className="text-muted-foreground">
                    {t('pipelines.trust.timeout', 'Timeout (minutes)')}: {stage.timeoutMin} ·{' '}
                    {t('pipelines.trust.cwd', 'Directory')}: {stage.cwd ?? '.'}
                  </p>
                </>
              )}
              {stage.type === 'gate' && (
                <p className="break-words text-muted-foreground">
                  {t('pipelines.trust.gate', 'Checks: {{checks}} · Person decides: {{when}}', {
                    checks: stage.auto.join('; ') || '—',
                    when: stage.manual.when
                  })}
                </p>
              )}
              {stage.onFailure && (
                <p className="break-words font-medium">
                  {t(
                    'pipelines.trust.onFailure',
                    'On failure: {{fixWith}} fixes it, up to {{attempts}} time(s), then {{rerun}} run again.',
                    {
                      fixWith: stage.onFailure.fixWith,
                      attempts: stage.onFailure.maxAttempts,
                      rerun: [stage.id, ...(stage.onFailure.rerun ?? [])].join(', ')
                    }
                  )}
                </p>
              )}
            </li>
          ))}
        </ol>
        <p className="text-xs text-muted-foreground">
          {t(
            'pipelines.trust.limits',
            'A duration limit stops the Run when it is reached. Spend limits are not enforced in this version; definitions requesting them are refused.'
          )}
        </p>
        {elevated.length > 0 && (
          <p className="text-xs font-medium">
            {t(
              'pipelines.trust.elevated',
              'Highlighted stages request automatic approval or full access. Full access can bypass the agent sandbox.'
            )}
          </p>
        )}
        {definition.stages.some(
          (stage) => stage.type === 'agent' && stage.permission === 'full-access'
        ) && (
          <label className="flex items-start gap-2 text-xs">
            <Checkbox
              checked={fullAccess}
              disabled={pending}
              onCheckedChange={(value) => setFullAccess(value === true)}
            />
            {t(
              'pipelines.trust.fullAccess',
              'Explicitly allow full access for this version. Otherwise, stages use your default unless bypass is already enabled in your settings.'
            )}
          </label>
        )}
        <p className="break-all font-mono text-2xs text-muted-foreground">
          {t('pipelines.trust.hash', 'SHA-256')}: {request.hash}
        </p>
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="ghost" disabled={pending} onClick={close}>
            {t('pipelines.trust.cancel', 'Cancel')}
          </Button>
          <Button disabled={pending} onClick={() => void approve()}>
            {pending
              ? t('pipelines.trust.approving', 'Approving…')
              : t('pipelines.trust.approve', 'Approve this version')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
