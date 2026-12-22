import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { PendingProtectedCommand } from '../../../../../../shared/rpc-contract/projects/protected-command-params'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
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

type Review = { command: PendingProtectedCommand | null }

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
  const [command, setCommand] = useState<PendingProtectedCommand | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!command) {
      return
    }
    const timeout = window.setTimeout(
      () => {
        if (input.current) {
          input.current.value = ''
        }
        setCommand(null)
        toast.error(t('settings.project.secrets.commandExpired', 'Protected command expired.'))
      },
      Math.max(0, command.expiresAt - Date.now())
    )
    return () => window.clearTimeout(timeout)
  }, [command, t])

  if (hostId !== LOCAL_EXECUTION_HOST_ID || isWebClientLocation()) {
    return null
  }

  const review = async (): Promise<void> => {
    setBusy(true)
    try {
      const result = await callRuntimeRpc<Review>(
        { kind: 'local' },
        'project.reviewProtectedCommand',
        { projectId },
        { timeoutMs: 10000 }
      )
      if (!result.command) {
        toast.info(
          t('settings.project.secrets.noCommand', 'No protected command is waiting on this host.')
        )
      } else if (result.command.projectId === projectId) {
        setCommand(result.command)
      }
    } catch {
      toast.error(
        t(
          'settings.project.secrets.reviewFailed',
          'Could not review the command. Check the execution host’s desktop and executable, then request a new review.'
        )
      )
    }
    setBusy(false)
  }

  const answer = async (approve: boolean): Promise<void> => {
    if (!command || busy) {
      return
    }
    if (approve && input.current && !input.current.reportValidity()) {
      return
    }
    const temporary = approve ? input.current?.value : undefined
    if (input.current) {
      input.current.value = ''
    }
    setCommand(null)
    setBusy(true)
    try {
      await callRuntimeRpc(
        { kind: 'local' },
        'project.answerProtectedCommand',
        {
          projectId,
          runtimeId: command.runtimeId,
          requestId: command.requestId,
          approve,
          ...(temporary !== undefined ? { temporary } : {})
        },
        { timeoutMs: 10000 }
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
                  'Trust the program, its arguments, scripts and other code it loads before approving. Orca checks the executable again before launch, but it can still change after that check. The program and its children can send the credential elsewhere. The CLI receives output with only literal matches redacted.'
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
                  onDrop={(event) => event.preventDefault()}
                  onPaste={(event) => {
                    const text = event.clipboardData.getData('text/plain')
                    const field = event.currentTarget
                    if (
                      /[\r\n\0]/.test(text) ||
                      text.length +
                        field.value.length -
                        ((field.selectionEnd ?? 0) - (field.selectionStart ?? 0)) >
                        field.maxLength
                    ) {
                      event.preventDefault()
                      field.value = ''
                      toast.error(
                        t(
                          'settings.project.secrets.invalidTemporary',
                          'Use a single line of up to 16,384 characters.'
                        )
                      )
                    }
                  }}
                  aria-describedby="temporary-secret-help"
                />
                <p id="temporary-secret-help" className="text-xs text-muted-foreground">
                  {t(
                    'settings.project.secrets.temporaryHelp',
                    'Enter a single line. Approval sends it once to this host. The request expires after two minutes. Orca does not save the credential.'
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
