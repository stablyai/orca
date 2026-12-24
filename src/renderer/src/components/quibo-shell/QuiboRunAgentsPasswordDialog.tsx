import type React from 'react'
import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel, DialogError } from '@/components/ui/dialog-parts'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'

/** Confirms turning agents on or off with the password of the computer's user. */
export function QuiboRunAgentsPasswordDialog({
  orgName,
  enable,
  onConfirm,
  onClose
}: {
  orgName: string
  /** What is being confirmed. */
  enable: boolean
  /** Answers why nothing changed; null when it is done. */
  onConfirm: (password: string) => Promise<string | null>
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  const submit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault()
    if (!password || busy) {
      return
    }
    setBusy(true)
    setProblem(null)
    const answer = await onConfirm(password)
    setPassword('')
    setBusy(false)
    setProblem(answer)
    if (answer === null) {
      onClose()
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent size="confirm" busy={busy} data-testid="quibo-run-agents-password">
        <DialogHeader>
          <DialogTitle>
            {enable
              ? t('quibo.shell.runAgents.confirmOn', 'Turn agents on?')
              : t('quibo.shell.runAgents.confirmOff', 'Turn agents off?')}
          </DialogTitle>
          <DialogDescription>
            {enable
              ? t(
                  'quibo.shell.runAgents.confirmOnDetail',
                  'Agents will take launched tickets of {{organisation}} on this computer.',
                  { organisation: orgName }
                )
              : t(
                  'quibo.shell.runAgents.confirmOffDetail',
                  'Agents will take no more tickets of {{organisation}} on this computer. Those at work finish their step.',
                  { organisation: orgName }
                )}
          </DialogDescription>
        </DialogHeader>
        <form id={id} className="space-y-1.5" onSubmit={(event) => void submit(event)}>
          <Label htmlFor={`${id}-password`}>
            {t('quibo.shell.runAgents.password', 'Password of this computer’s user')}
          </Label>
          <Input
            id={`${id}-password`}
            type="password"
            autoFocus
            autoComplete="off"
            maxLength={1024}
            value={password}
            disabled={busy}
            onChange={(event) => setPassword(event.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            {t(
              'quibo.shell.runAgents.passwordUse',
              'The system checks it. Quibo does not keep it. Never give it to an agent.'
            )}
          </p>
        </form>
        {problem ? <DialogError>{problem}</DialogError> : null}
        <DialogFooter>
          <DialogCancel />
          <Button type="submit" form={id} size="sm" disabled={busy || !password}>
            {busy
              ? t('quibo.shell.runAgents.checking', 'Checking…')
              : enable
                ? t('quibo.shell.runAgents.turnOn', 'Turn on')
                : t('quibo.shell.runAgents.turnOff', 'Turn off')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
