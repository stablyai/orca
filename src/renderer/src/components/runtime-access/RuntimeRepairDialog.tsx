import { Loader2, Link2 } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { cleanPastedPairingCode } from '#shared/remote-runtime/pairing/pasted-pairing-code'
import { parseHostAccessLink } from '#shared/remote-runtime/pairing/remote-pairing-address'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import { translateHostAccessLinkError } from '@/lib/remote-pairing/remote-pairing-copy'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { refreshRuntimeEnvironmentCatalog } from '@/runtime/rpc/environment-revisions/runtime-environment-pairing-refresh'
import { clearRuntimeCompatibilityCache } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { useAppStore } from '@/store/index'
import {
  RuntimeHostAccessFailureAlert,
  type RuntimeHostAccessFailure
} from './RuntimeHostAccessFailureAlert'

type RuntimeRepairDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  environmentId: string
  name: string
  onCloseAutoFocus?: (event: Event) => void
  onRepaired?: () => void
}

export function RuntimeRepairDialog({
  open,
  onOpenChange,
  environmentId,
  name,
  onCloseAutoFocus,
  onRepaired
}: RuntimeRepairDialogProps): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const [unsaved, setUnsaved] = useState(false)
  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent
        className="sm:max-w-md"
        data-unsaved-draft={unsaved || undefined}
        onCloseAutoFocus={onCloseAutoFocus}
        onInteractOutside={preventOutsideDismissWhenDirty(() => unsaved)}
      >
        {/* Unmount form content on close so reopening starts with an empty link. */}
        <RuntimeRepairForm
          environmentId={environmentId}
          name={name}
          busy={busy}
          setBusy={setBusy}
          onUnsavedChange={setUnsaved}
          onRepaired={onRepaired}
          onClose={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  )
}

function RuntimeRepairForm({
  environmentId,
  name,
  busy,
  setBusy,
  onUnsavedChange,
  onRepaired,
  onClose
}: {
  environmentId: string
  name: string
  busy: boolean
  setBusy: (busy: boolean) => void
  onUnsavedChange: (unsaved: boolean) => void
  onRepaired?: () => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [accessLink, setAccessLink] = useState('')
  const [failure, setFailure] = useState<RuntimeHostAccessFailure | null>(null)
  const mountedRef = useMountedRef()
  const parsed = useMemo(() => parseHostAccessLink(accessLink), [accessLink])
  const [attempted, setAttempted] = useState(false)
  const inputError = (attempted || accessLink.trim() !== '') && !parsed.ok

  const unsaved = accessLink.trim() !== ''
  useEffect(() => {
    onUnsavedChange(unsaved)
    return () => onUnsavedChange(false)
  }, [unsaved, onUnsavedChange])

  const submit = async (): Promise<void> => {
    if (!parsed.ok || busy) {
      return
    }
    setBusy(true)
    setFailure(null)
    try {
      const result = await window.api.runtimeEnvironments.repairFromPairingCode({
        selector: environmentId,
        pairingCode: accessLink.trim()
      })
      if (!result.ok) {
        if (mountedRef.current) {
          setFailure(result)
        }
        return
      }
      clearRuntimeCompatibilityCache(environmentId)
      await refreshRuntimeEnvironmentCatalog()
      await useAppStore.getState().readRuntimeHostStatusSnapshots()
      onRepaired?.()
      toast.success(
        t('auto.components.settings.RuntimeRepairDialog.success', 'Re-paired with {{name}}', {
          name
        })
      )
      if (mountedRef.current) {
        onClose()
      }
    } catch (error) {
      toast.error(
        readIpcErrorDetail(error) ??
          t('auto.components.settings.RuntimeRepairDialog.failed', 'Re-pair failed')
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault()
        setAttempted(true)
        void submit()
      }}
    >
      <DialogHeader>
        <DialogTitle>
          {t('auto.components.settings.RuntimeRepairDialog.title', 'Re-pair {{name}}', {
            name
          })}
        </DialogTitle>
        <DialogDescription>
          {t(
            'auto.components.settings.RuntimeRepairDialog.descriptionShareComputer',
            '{{name}} no longer accepts this computer. On {{name}}, open Settings → Remote Orca Servers → Share this computer, create a link for another Orca, then paste it here.',
            { name }
          )}
        </DialogDescription>
      </DialogHeader>
      <div className="space-y-2">
        <Label htmlFor="runtime-repair-access-link">
          {t('auto.components.settings.RuntimeHostAccessForm.accessLink', 'Access link')}
        </Label>
        <Input
          id="runtime-repair-access-link"
          autoFocus
          value={accessLink}
          disabled={busy}
          aria-invalid={inputError || failure !== null}
          aria-describedby={
            failure
              ? 'runtime-repair-error'
              : inputError
                ? 'runtime-repair-access-link-error'
                : 'runtime-repair-access-link-help'
          }
          onChange={(event) => {
            setFailure(null)
            setAccessLink(cleanPastedPairingCode(event.target.value))
          }}
          placeholder={t(
            'auto.components.settings.RuntimeHostAccessForm.accessLinkPlaceholder',
            'orca://pair?code=...'
          )}
          className="min-w-0 font-mono"
        />
        {inputError && !parsed.ok ? (
          <p id="runtime-repair-access-link-error" className="text-xs text-destructive">
            {translateHostAccessLinkError(parsed.kind, t)}
          </p>
        ) : null}
        <p id="runtime-repair-access-link-help" className="text-xs text-muted-foreground">
          {t(
            'auto.components.settings.RuntimeRepairDialog.accessLinkHelp',
            'On a server with no screen, run `orca pair` there to get a link.'
          )}
        </p>
      </div>
      {failure ? (
        <RuntimeHostAccessFailureAlert
          id="runtime-repair-error"
          failure={failure}
          endpoint={parsed.ok ? parsed.value.displayEndpoint : null}
        />
      ) : null}
      <DialogFooter>
        <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
          {t('auto.components.settings.RuntimeHostAccessForm.cancel', 'Cancel')}
        </Button>
        <Button type="submit" disabled={busy}>
          {busy ? <Loader2 className="animate-spin" /> : <Link2 />}
          {t('auto.components.settings.RuntimeRepairDialog.submit', 'Re-pair')}
        </Button>
      </DialogFooter>
    </form>
  )
}
