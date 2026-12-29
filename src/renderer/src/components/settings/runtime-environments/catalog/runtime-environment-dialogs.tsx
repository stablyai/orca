import { Loader2, Trash2 } from 'lucide-react'
import type { PublicKnownRuntimeEnvironment } from '../../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { useTranslate } from '@/i18n/use-translate'
import { ServerUnsavedTextsNotice } from '../../../sidebar/host-lifecycle/ServerUnsavedTextsNotice'
import { Button } from '../../../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../../ui/dialog'
import { DialogError } from '../../../ui/dialog-parts'

export function RuntimeEnvironmentSwitchDialog({
  pendingSwitchValue,
  switchingValue,
  switchError,
  getEnvironmentLabel,
  onCloseAutoFocus,
  onOpenChange,
  onCancel,
  onConfirm
}: {
  pendingSwitchValue: string | null
  switchingValue: string | null
  switchError: string | null
  getEnvironmentLabel: (value: string) => string
  onCloseAutoFocus: (event: Event) => void
  onOpenChange: (open: boolean) => void
  onCancel: () => void
  onConfirm: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Dialog open={pendingSwitchValue !== null} onOpenChange={onOpenChange}>
      <DialogContent size="confirm" scrollable onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle>
            {t('auto.components.settings.RuntimeEnvironmentsPane.6f303a89a3', 'Switch server')}
          </DialogTitle>
          <DialogDescription asChild>
            <div className="space-y-3">
              <p>
                {t(
                  'auto.components.settings.RuntimeEnvironmentsPane.b2290ed203',
                  'Orca will focus this host and load its projects. Existing terminals and browser tabs on other hosts stay alive.'
                )}
              </p>
              {pendingSwitchValue ? (
                <div className="rounded-md border border-border/70 bg-muted/35 px-3 py-2 text-xs">
                  <div>
                    {t('auto.components.settings.RuntimeEnvironmentsPane.05e0fc3ebf', 'Switch to')}
                  </div>
                  <div className="mt-0.5 font-medium break-words text-foreground">
                    {getEnvironmentLabel(pendingSwitchValue)}
                  </div>
                </div>
              ) : null}
            </div>
          </DialogDescription>
        </DialogHeader>
        {switchError ? <DialogError>{switchError}</DialogError> : null}
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onCancel} disabled={switchingValue !== null}>
            {t('auto.components.settings.RuntimeEnvironmentsPane.af53761f31', 'Cancel')}
          </Button>
          <Button size="sm" onClick={onConfirm} disabled={switchingValue !== null}>
            {switchingValue !== null ? <Loader2 className="animate-spin" /> : null}
            {t('auto.components.settings.RuntimeEnvironmentsPane.d2e00809e4', 'Switch')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function RuntimeEnvironmentRemoveDialog({
  pendingRemove,
  removingId,
  removeError,
  removingActiveServer,
  allowLocalRuntime,
  onOpenChange,
  onCancel,
  onConfirm
}: {
  pendingRemove: PublicKnownRuntimeEnvironment | null
  removingId: string | null
  removeError: string | null
  removingActiveServer: boolean
  allowLocalRuntime: boolean
  onOpenChange: (open: boolean) => void
  onCancel: () => void
  onConfirm: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Dialog open={pendingRemove !== null} onOpenChange={onOpenChange}>
      <DialogContent size="confirm" scrollable>
        <DialogHeader>
          <DialogTitle>
            {t('auto.components.settings.RuntimeEnvironmentsPane.4ae8a4a381', 'Remove server')}
          </DialogTitle>
          <DialogDescription asChild>
            <div className="space-y-3">
              <p>
                {removingActiveServer
                  ? allowLocalRuntime
                    ? t(
                        'auto.components.settings.RuntimeEnvironmentsPane.removeDefaultServerDesktopDescription',
                        'This server is the default host for new projects. Choose Make default on the This computer card before removing it. Existing host sessions are left alone.'
                      )
                    : t(
                        'auto.components.settings.RuntimeEnvironmentsPane.removeDefaultServerRowMenuDescription',
                        'This server is the default host for new projects. Change the default from a server’s ⋯ menu before removing it. Existing host sessions are left alone.'
                      )
                  : t(
                      'auto.components.settings.RuntimeEnvironmentsPane.ed3e3f069d',
                      'This removes the saved server from Orca. It does not change the default host for new projects.'
                    )}
              </p>
              {pendingRemove ? (
                <div className="rounded-md border border-border/70 bg-muted/35 px-3 py-2 text-xs">
                  <div className="font-medium break-words text-foreground">
                    {pendingRemove.name}
                  </div>
                  <div className="mt-0.5 font-mono break-words">
                    {pendingRemove.endpoints[0]?.endpoint ??
                      t(
                        'auto.components.settings.RuntimeEnvironmentsPane.6ef71985da',
                        'No endpoint'
                      )}
                  </div>
                </div>
              ) : null}
              {pendingRemove && !removingActiveServer ? (
                <ServerUnsavedTextsNotice environmentId={pendingRemove.id} />
              ) : null}
            </div>
          </DialogDescription>
        </DialogHeader>
        {removeError ? <DialogError>{removeError}</DialogError> : null}
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onCancel} disabled={removingId !== null}>
            {t('auto.components.settings.RuntimeEnvironmentsPane.af53761f31', 'Cancel')}
          </Button>
          <Button
            variant="destructive"
            size="sm"
            onClick={onConfirm}
            disabled={removingId !== null}
          >
            {removingId !== null ? <Loader2 className="animate-spin" /> : <Trash2 />}
            {t('auto.components.settings.RuntimeEnvironmentsPane.d25f0688b1', 'Remove')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
