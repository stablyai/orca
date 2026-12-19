import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { PendingProtectedCommand } from '../../../../../../shared/rpc-contract/projects/protected-command-params'
import { getRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { getProjectCloneCheckTarget } from '@/store/projects/project-host-routing'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter
} from '../../../ui/dialog'
import { DialogCancel } from '../../../ui/dialog-parts'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'

type Review = { command: PendingProtectedCommand; remainingMs: number } | { command: null }
type Selection = { command: PendingProtectedCommand; revision?: number; deadline: number }

export function ProjectProtectedCommandReview({
  projectId,
  hostId,
  hostLabel
}: {
  projectId: string
  hostId: ExecutionHostId
  hostLabel: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const input = useRef<HTMLInputElement>(null)
  const [selection, setSelection] = useState<Selection | null>(null)
  const [busy, setBusy] = useState(false)
  const target = getProjectCloneCheckTarget(hostId)
  const parsed = parseExecutionHostId(hostId)
  const command = selection?.command

  useEffect(() => {
    if (!selection) {
      return
    }
    const timeout = window.setTimeout(
      () => {
        if (input.current) {
          input.current.value = ''
        }
        setSelection(null)
        toast.error(t('settings.project.secrets.commandExpired', 'Protected command expired.'))
      },
      Math.max(0, selection.deadline - Date.now())
    )
    return () => window.clearTimeout(timeout)
  }, [selection, t])

  if (!target || !parsed || parsed.kind === 'ssh') {
    return null
  }

  const review = async (): Promise<void> => {
    const revision =
      target.kind === 'environment'
        ? getRuntimeEnvironmentRevision(target.environmentId)
        : undefined
    if (target.kind === 'environment' && !revision) {
      toast.error(
        t(
          'settings.project.secrets.reviewFailed',
          'Cannot review commands. Check the selected host and update Orca on both devices.'
        )
      )
      return
    }
    setBusy(true)
    const start = Date.now()
    try {
      const result = await callRuntimeRpc<Review>(
        target,
        'project.reviewProtectedCommand',
        { projectId },
        { expectedEnvironmentPairingRevision: revision, timeoutMs: 10000 }
      )
      if (!result.command) {
        toast.info(
          t('settings.project.secrets.noCommand', 'No protected command is waiting on this host.')
        )
      } else if (result.command.projectId === projectId) {
        setSelection({
          command: result.command,
          revision,
          deadline: start + Math.min(result.remainingMs, 120000)
        })
      }
    } catch {
      toast.error(
        t(
          'settings.project.secrets.reviewFailed',
          'Cannot review commands. Check the selected host and update Orca on both devices.'
        )
      )
    }
    setBusy(false)
  }

  const answer = async (approve: boolean): Promise<void> => {
    if (!selection || !command || busy) {
      return
    }
    if (approve && input.current && !input.current.reportValidity()) {
      return
    }
    const temporary = approve ? input.current?.value : undefined
    if (input.current) {
      input.current.value = ''
    }
    setSelection(null)
    if (Date.now() >= selection.deadline) {
      toast.error(t('settings.project.secrets.commandExpired', 'Protected command expired.'))
      return
    }
    setBusy(true)
    try {
      await callRuntimeRpc(
        target,
        'project.answerProtectedCommand',
        {
          projectId,
          runtimeId: command.runtimeId,
          requestId: command.requestId,
          approve,
          ...(temporary !== undefined ? { temporary } : {})
        },
        {
          timeoutMs: 10000,
          expectedEnvironmentPairingRevision: selection.revision,
          expectedEnvironmentRuntimeId: command.runtimeId
        }
      )
      toast.success(
        approve
          ? t(
              'settings.project.secrets.commandApproved',
              'Approved once. Check the requesting CLI for the result.'
            )
          : t('settings.project.secrets.commandDeclined', 'Command declined.')
      )
    } catch {
      toast.error(
        t(
          'settings.project.secrets.answerFailed',
          'Could not confirm the decision. Check the requesting CLI before trying again.'
        )
      )
    }
    setBusy(false)
  }

  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={busy}
        onClick={() => void review()}
      >
        {t('settings.project.secrets.reviewCommand', 'Review command')}
      </Button>
      {command ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) {
              void answer(false)
            }
          }}
        >
          <DialogContent size="form" surface="security" scrollable initialFocus="cancel">
            <DialogHeader>
              <DialogTitle>
                {t('settings.project.secrets.commandTitle', 'Run one protected command?')}
              </DialogTitle>
              <DialogDescription>
                {t(
                  'settings.project.secrets.commandTrust',
                  'Only approve a trusted program. It and its children can read the credential and contact other destinations. The requesting CLI gets output with literal matches redacted. Transformed values can still be exposed.'
                )}
              </DialogDescription>
            </DialogHeader>
            <pre
              dir="ltr"
              className="whitespace-pre-wrap wrap-anywhere rounded-md bg-muted/50 p-3 font-mono text-xs"
            >
              {JSON.stringify(
                {
                  host: hostLabel,
                  hostId,
                  runtimeId: command.runtimeId,
                  projectId,
                  cwd: command.cwd,
                  argv: command.argv,
                  variable: command.variable,
                  source: command.source
                },
                null,
                2
              )}
            </pre>
            {command.source === 'temporary' ? (
              <div className="space-y-1.5">
                <Label variant="dialog-field" htmlFor="temporary-command-secret">
                  {t('settings.project.secrets.secureInput', 'Secure Input')}
                </Label>
                <Input
                  ref={input}
                  id="temporary-command-secret"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  required
                  maxLength={16384}
                  aria-describedby="temporary-secret-help"
                />
                <p id="temporary-secret-help" className="text-xs text-muted-foreground">
                  {t(
                    'settings.project.secrets.temporaryHelp',
                    'Sent once to this host on approval. The request expires after two minutes. Orca does not save the credential.'
                  )}
                </p>
              </div>
            ) : null}
            <DialogFooter>
              <DialogCancel variant="ghost">
                {t('settings.project.secrets.declineCommand', 'Decline')}
              </DialogCancel>
              <Button type="button" size="sm" disabled={busy} onClick={() => void answer(true)}>
                {t('settings.project.secrets.approveOnce', 'Approve once')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  )
}
