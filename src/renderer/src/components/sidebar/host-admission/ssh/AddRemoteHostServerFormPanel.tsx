import { useState } from 'react'
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { ParseHostAccessLinkResult } from '../../../../../../shared/remote-runtime/pairing/remote-pairing-address'
import type { PairingVerificationStage } from '../../../../../../shared/remote-runtime/pairing/remote-pairing-verification'
import { pairingStageLabel } from '@/lib/remote-pairing/pairing-stage-copy'
import { RemoteServerFields } from './AddRemoteHostFields'

export function AddRemoteHostServerFormPanel({
  name,
  pairingCode,
  parsedLink,
  allowLoopback,
  disabled,
  stage,
  canSubmit,
  onNameChange,
  onPairingCodeChange,
  onAllowLoopbackChange,
  onSubmit,
  onCancel
}: {
  name: string
  pairingCode: string
  parsedLink: ParseHostAccessLinkResult
  allowLoopback: boolean
  disabled: boolean
  /** Null while idle; while set, closing the dialog cancels instead of blocking. */
  stage: PairingVerificationStage | null
  canSubmit: boolean
  onNameChange: (value: string) => void
  onPairingCodeChange: (value: string) => void
  onAllowLoopbackChange: (value: boolean) => void
  onSubmit: () => void
  onCancel: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [attempted, setAttempted] = useState(false)
  const submit = (): void => {
    setAttempted(true)
    if (!disabled && canSubmit) {
      onSubmit()
    }
  }
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {t('auto.components.sidebar.AddRemoteHostDialog.serverTitle', 'Add remote server')}
        </DialogTitle>
        <DialogDescription>
          {t(
            'auto.components.sidebar.AddRemoteHostDialog.serverDescription',
            'Pair with Orca on another computer on the same network.'
          )}
        </DialogDescription>
      </DialogHeader>

      <RemoteServerFields
        attempted={attempted}
        name={name}
        pairingCode={pairingCode}
        parsedLink={parsedLink}
        disabled={disabled}
        onNameChange={onNameChange}
        onPairingCodeChange={onPairingCodeChange}
        allowLoopback={allowLoopback}
        onAllowLoopbackChange={onAllowLoopbackChange}
        onSubmit={submit}
      />

      <p className="text-xs text-muted-foreground">
        {t(
          'auto.components.sidebar.AddRemoteHostDialog.serverRunsAsYou',
          'This device will be able to run commands as you on this server.'
        )}
      </p>

      <DialogFooter className="sm:justify-between">
        {stage ? (
          <p role="status" aria-live="polite" className="text-xs text-muted-foreground">
            {pairingStageLabel(stage, t)}
          </p>
        ) : (
          <span />
        )}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button type="button" variant="outline" onClick={onCancel}>
            {t('auto.components.sidebar.AddRemoteHostDialog.cancel', 'Cancel')}
          </Button>
          <Button
            type="button"
            onClick={submit}
            disabled={
              disabled ||
              (parsedLink.ok && parsedLink.value.endpointKind === 'loopback' && !allowLoopback)
            }
          >
            {disabled
              ? t('auto.components.sidebar.AddRemoteHostDialog.saving', 'Saving...')
              : t('auto.components.sidebar.AddRemoteHostDialog.save', 'Save')}
          </Button>
        </div>
      </DialogFooter>
    </>
  )
}
