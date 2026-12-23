// @protected-copy scope=file
// All text comes from signOutCopy, which no language pack can reach.
import type React from 'react'
import { useRef, useState } from 'react'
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
import { QUIBO_SHELL_THEME_VARS } from './quibo-shell-types'
import { signOutCopy } from './quibo-sign-out-copy'
import type { QuiboSignOut, QuiboSignOutProblem } from './use-quibo-sign-out'

type ConfirmationProps = {
  signOut: QuiboSignOut
  asked: NonNullable<QuiboSignOut['asked']>
}

function Confirmation({
  signOut: { cancel, confirm },
  asked: { org, computer, elsewhere, last }
}: ConfirmationProps): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<QuiboSignOutProblem | null>(null)
  const openerRef = useRef(document.activeElement)
  const signOut = async (): Promise<void> => {
    setBusy(true)
    setProblem(await confirm())
    setBusy(false)
  }
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && cancel()}>
      <DialogContent
        size="confirm"
        initialFocus="cancel"
        busy={busy}
        className="dark"
        style={QUIBO_SHELL_THEME_VARS as React.CSSProperties}
        data-testid="quibo-sign-out-dialog"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          const opener = openerRef.current
          const target =
            opener instanceof HTMLElement && opener.isConnected && opener !== document.body
              ? opener
              : document.querySelector<HTMLElement>('[data-testid="quibo-personal-menu"]')
          target?.focus()
        }}
      >
        <DialogHeader>
          <DialogTitle>{signOutCopy('title', { organisation: org.name })}</DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {signOutCopy('removes', { computer, address: org.engineUrl })}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2 text-[13px] leading-normal text-muted-foreground">
          <p>{signOutCopy('secrets')}</p>
          <p>{signOutCopy('keeps')}</p>
          <p data-testid="quibo-sign-out-then">
            {elsewhere.length > 0
              ? signOutCopy('thenElsewhere', { computers: elsewhere.join(', ') })
              : signOutCopy(last ? 'thenLast' : 'thenOther')}
          </p>
        </div>
        {problem ? <DialogError>{problem.text}</DialogError> : null}
        <DialogFooter>
          <DialogCancel>{signOutCopy(problem?.stillCopied ? 'close' : 'cancel')}</DialogCancel>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            disabled={busy}
            data-testid="quibo-sign-out-confirm"
            onClick={() => void signOut()}
          >
            {signOutCopy(problem?.stillCopied ? 'retry' : 'action')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function QuiboSignOutDialog({
  signOut
}: {
  signOut: QuiboSignOut
}): React.JSX.Element | null {
  return signOut.asked ? <Confirmation signOut={signOut} asked={signOut.asked} /> : null
}
