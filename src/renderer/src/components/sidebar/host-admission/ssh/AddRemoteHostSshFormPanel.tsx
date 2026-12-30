import { useState } from 'react'
import type { SshFieldError } from './add-remote-host-ssh-actions'
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { EditingTarget } from '../../../ssh-host-form/ssh-target-draft'
import { SshHostFields } from './AddRemoteHostFields'

export function AddRemoteHostSshFormPanel({
  form,
  disabled,
  preferAdvancedOpen,
  configIdentityAlias,
  onFormChange,
  onSubmit,
  onCancel,
  onFillFromConfig,
  onFillFromVast,
  vastFilledName,
  serverLabel
}: {
  form: EditingTarget
  disabled: boolean
  preferAdvancedOpen: boolean
  configIdentityAlias: string | null
  onFormChange: (updater: (prev: EditingTarget) => EditingTarget) => void
  onSubmit: (report: (error: SshFieldError) => void) => void
  onCancel: () => void
  /** Absent for a server's host: this client's ~/.ssh/config says nothing about the server's. */
  onFillFromConfig?: () => void
  /** Absent where there is no desktop app to hold the Vast.ai key. */
  onFillFromVast?: () => void
  /** The Vast.ai instance the form was filled from, until another source fills it. */
  vastFilledName?: string | null
  /** Set when the host is saved on a paired server rather than on this client. */
  serverLabel?: string
}): React.JSX.Element {
  const t = useTranslate()
  const [error, setError] = useState<SshFieldError | null>(null)
  const submit = (): void => {
    if (!disabled) {
      setError(null)
      onSubmit(setError)
    }
  }
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {serverLabel
            ? t(
                'auto.components.sidebar.AddRemoteHostDialog.serverSshTitle',
                'Add SSH host to {{server}}',
                { server: serverLabel }
              )
            : t('auto.components.sidebar.AddRemoteHostDialog.sshTitle', 'Add SSH host')}
        </DialogTitle>
        <DialogDescription>
          {serverLabel
            ? t(
                'auto.components.sidebar.AddRemoteHostDialog.serverSshDescription',
                '{{server}} saves this host and connects to it. Passwords and passphrases are asked for when it connects.',
                { server: serverLabel }
              )
            : t(
                'auto.components.sidebar.AddRemoteHostDialog.sshDescription',
                'Add a persistent machine you can log into over SSH.'
              )}
        </DialogDescription>
      </DialogHeader>

      {configIdentityAlias ? (
        <p role="status" className="wrap-anywhere text-xs text-muted-foreground">
          {t(
            'auto.components.sidebar.AddRemoteHostDialog.sshConfigPickerFilled',
            'Filled from {{value0}}. Review and Save.',
            { value0: configIdentityAlias }
          )}
        </p>
      ) : null}

      {vastFilledName ? (
        <p role="status" className="wrap-anywhere text-xs text-muted-foreground">
          {t(
            'auto.components.sidebar.AddRemoteHostDialog.vastFilled',
            'Filled from Vast.ai instance {{instance}}. Its address can change when it restarts.',
            { instance: vastFilledName }
          )}
        </p>
      ) : null}

      <SshHostFields
        form={form}
        disabled={disabled}
        preferAdvancedOpen={preferAdvancedOpen}
        configIdentityAlias={configIdentityAlias}
        onFormChange={(update) => {
          setError(null)
          onFormChange(update)
        }}
        error={error}
        onSubmit={submit}
        onOpenRoutingSettings={onCancel}
        offerProxyConnectionReuse={!serverLabel}
      />

      <DialogFooter className="flex-row flex-wrap items-center justify-between sm:justify-between">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 self-center">
          {onFillFromConfig ? (
            <Button
              type="button"
              variant="link-muted"
              size="inlineText"
              onClick={onFillFromConfig}
              disabled={disabled}
            >
              {t(
                'auto.components.sidebar.AddRemoteHostDialog.fillFromSshConfig',
                'Fill from ~/.ssh/config…'
              )}
            </Button>
          ) : null}
          {onFillFromVast ? (
            <Button
              type="button"
              variant="link-muted"
              size="inlineText"
              onClick={onFillFromVast}
              disabled={disabled}
            >
              {t('auto.components.sidebar.AddRemoteHostDialog.fillFromVast', 'Fill from Vast.ai…')}
            </Button>
          ) : null}
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" onClick={onCancel} disabled={disabled}>
            {t('auto.components.sidebar.AddRemoteHostDialog.cancel', 'Cancel')}
          </Button>
          <Button type="button" onClick={submit} disabled={disabled}>
            {disabled
              ? t('auto.components.sidebar.AddRemoteHostDialog.saving', 'Saving...')
              : t('auto.components.sidebar.AddRemoteHostDialog.save', 'Save')}
          </Button>
        </div>
      </DialogFooter>
    </>
  )
}
