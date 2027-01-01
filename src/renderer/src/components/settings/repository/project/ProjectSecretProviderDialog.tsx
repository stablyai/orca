import type { ComponentProps, ReactNode } from 'react'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../../ui/dialog'
import { DialogCancel, DialogDisclosure, DialogError } from '../../../ui/dialog-parts'

/** The dialog around one secret provider's fields. */
export function ProjectSecretProviderDialog({
  open,
  saving,
  errorText,
  connected,
  title,
  description,
  verifyHelp,
  verifyCommand,
  children,
  onOpenChange,
  onInteractOutside,
  onSubmit,
  onDisconnect
}: {
  open: boolean
  saving: boolean
  errorText: string | null
  connected: boolean | undefined
  title: ReactNode
  description: ReactNode
  verifyHelp: string
  verifyCommand: string
  children: ReactNode
  onOpenChange: (open: boolean) => void
  onInteractOutside: ComponentProps<typeof DialogContent>['onInteractOutside']
  onSubmit: () => void
  onDisconnect: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Dialog open={open} onOpenChange={(next) => !saving && onOpenChange(next)}>
      <DialogContent size="form" busy={saving} onInteractOutside={onInteractOutside}>
        <DialogHeader>
          <DialogTitle>
            <span className="inline-flex items-center gap-2">{title}</span>
          </DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>

        <form
          onSubmit={(event) => {
            event.preventDefault()
            onSubmit()
          }}
          className="space-y-4"
        >
          {children}

          <DialogDisclosure
            variant="plain"
            status="muted"
            label={t('settings.project.connectors.verifyCliLabel', 'Verify CLI connection')}
          >
            <div className="space-y-1.5">
              <p className="text-xs text-muted-foreground">{verifyHelp}</p>
              <div className="flex items-center justify-between gap-2 rounded-md bg-muted/50 px-2.5 py-1.5">
                <code className="truncate font-mono text-xs text-foreground">{verifyCommand}</code>
                <CopyTextButton
                  text={verifyCommand}
                  label={t('settings.project.connectors.copyVerifyCmd', 'Copy verify command')}
                />
              </div>
            </div>
          </DialogDisclosure>

          {errorText ? <DialogError>{errorText}</DialogError> : null}

          <DialogFooter
            start={
              connected ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost-muted-destructive"
                  disabled={saving}
                  onClick={onDisconnect}
                >
                  {t('settings.project.connectors.disconnect', 'Disconnect')}
                </Button>
              ) : undefined
            }
          >
            <DialogCancel variant="ghost" />
            <Button type="submit" size="sm" disabled={saving}>
              {t('common.save', 'Save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
