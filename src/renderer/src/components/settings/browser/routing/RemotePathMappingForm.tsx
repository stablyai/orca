import type React from 'react'
import { useId, useState } from 'react'
import { FolderOpen } from 'lucide-react'
import {
  canonicalExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  isValidRemotePathMappingHostId,
  isValidRemotePathPrefix,
  type RemotePathMapping
} from '#shared/file-access/remote-path-mapping'
import { HostCombobox, type HostComboboxOption } from '@/components/host-picker/HostCombobox'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import { isImeCompositionKeyDown } from '@/lib/text-input/ime/ime-composition-keyboard-event'

export type RemotePathMappingDraft = {
  id: string
  hostId: string
  hostPrefix: string
  localPrefix: string
  openLocallyByDefault: boolean
}

type RemotePathMappingFormProps = {
  initialDraft: RemotePathMappingDraft
  hostOptions: readonly HostComboboxOption[]
  isSaving?: boolean
  saveError?: string | null
  onSave: (mapping: RemotePathMapping) => void | Promise<void>
  onCancel: () => void
}

export function RemotePathMappingForm({
  initialDraft,
  hostOptions,
  isSaving = false,
  saveError = null,
  onSave,
  onCancel
}: RemotePathMappingFormProps): React.JSX.Element {
  const t = useTranslate()
  const fieldId = useId()
  const [hostId, setHostId] = useState(initialDraft.hostId)
  const [hostPrefix, setHostPrefix] = useState(initialDraft.hostPrefix)
  const [localPrefix, setLocalPrefix] = useState(initialDraft.localPrefix)
  const [openLocallyByDefault, setOpenLocallyByDefault] = useState(
    initialDraft.openLocallyByDefault
  )
  const [attempted, setAttempted] = useState(false)

  const hostValid = isValidRemotePathMappingHostId(hostId)
  const hostPrefixValid = isValidRemotePathPrefix(hostPrefix)
  const localPrefixValid = isValidRemotePathPrefix(localPrefix)

  const validationError = !attempted
    ? null
    : !hostValid
      ? t('settings.browser.remotePathMappings.errorSelectHost', 'Select a remote host.')
      : !hostPrefixValid
        ? t(
            'settings.browser.remotePathMappings.errorHostPrefix',
            'Enter an absolute folder path on the remote host without “..” segments.'
          )
        : !localPrefixValid
          ? t(
              'settings.browser.remotePathMappings.errorLocalPrefix',
              'Enter an absolute folder path on this computer without “..” segments.'
            )
          : null

  const handleSave = (): void => {
    setAttempted(true)
    if (!hostValid || !hostPrefixValid || !localPrefixValid) {
      return
    }
    const canonicalHost: ExecutionHostId | null = canonicalExecutionHostId(hostId)
    if (!canonicalHost) {
      return
    }
    // Preserve exact host/local prefix characters (including trailing spaces on POSIX folders).
    void onSave({
      id: initialDraft.id,
      hostId: canonicalHost,
      hostPrefix,
      localPrefix,
      ...(openLocallyByDefault ? { openLocallyByDefault: true } : {})
    })
  }

  const handleBrowseLocalFolder = async (): Promise<void> => {
    const picked = await window.api.shell.pickDirectory({
      defaultPath: localPrefix.trim().length > 0 ? localPrefix : undefined
    })
    if (picked) {
      setLocalPrefix(picked)
    }
  }

  const handleInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (isImeCompositionKeyDown(event)) {
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      handleSave()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      onCancel()
    }
  }

  return (
    <div data-settings-row="" className="space-y-3 py-3.5">
      <div className="space-y-1.5">
        <Label variant="dialog-field" htmlFor={`${fieldId}-host`}>
          {t('settings.browser.remotePathMappings.hostLabel', 'Remote host')}
        </Label>
        <HostCombobox
          id={`${fieldId}-host`}
          value={hostId}
          onChange={setHostId}
          options={hostOptions}
          size="sm"
          className="w-full justify-between"
          placeholder={
            hostOptions.length > 0
              ? t('settings.browser.remotePathMappings.hostPlaceholder', 'Select a remote host')
              : t('settings.browser.remotePathMappings.noRemoteHosts', 'No remote hosts paired yet')
          }
          ariaLabel={t('settings.browser.remotePathMappings.hostLabel', 'Remote host')}
          disabled={hostOptions.length === 0}
        />
      </div>

      <div className="space-y-1.5">
        <Label variant="dialog-field" htmlFor={`${fieldId}-host-prefix`}>
          {t('settings.browser.remotePathMappings.hostPrefixLabel', 'Remote host folder prefix')}
        </Label>
        <Input
          id={`${fieldId}-host-prefix`}
          value={hostPrefix}
          onChange={(event) => setHostPrefix(event.target.value)}
          onKeyDown={handleInputKeyDown}
          placeholder={t(
            'settings.browser.remotePathMappings.hostPrefixPlaceholder',
            'G:\\My Drive'
          )}
          aria-invalid={attempted && !hostPrefixValid}
          variant="path"
          className="h-8"
          spellCheck={false}
          autoComplete="off"
        />
      </div>

      <div className="space-y-1.5">
        <Label variant="dialog-field" htmlFor={`${fieldId}-local-prefix`}>
          {t(
            'settings.browser.remotePathMappings.localPrefixLabel',
            'Local folder on this computer'
          )}
        </Label>
        <div className="flex items-center gap-2">
          <Input
            id={`${fieldId}-local-prefix`}
            value={localPrefix}
            onChange={(event) => setLocalPrefix(event.target.value)}
            onKeyDown={handleInputKeyDown}
            placeholder={t(
              'settings.browser.remotePathMappings.localPrefixPlaceholder',
              '/Users/me/Library/CloudStorage/GoogleDrive/My Drive'
            )}
            aria-invalid={attempted && !localPrefixValid}
            variant="path"
            className="h-8 min-w-0 flex-1"
            spellCheck={false}
            autoComplete="off"
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void handleBrowseLocalFolder()}
            className="shrink-0"
          >
            <FolderOpen className="size-3.5" />
            {t('settings.browser.remotePathMappings.browse', 'Browse…')}
          </Button>
        </div>
      </div>

      <div className="flex items-start justify-between gap-4 pt-1">
        <div className="min-w-0 space-y-0.5">
          <Label htmlFor={`${fieldId}-default-local`} className="w-fit select-text">
            {t(
              'settings.browser.remotePathMappings.openLocallyByDefault',
              'Open locally by default'
            )}
          </Label>
          <p className="text-xs text-muted-foreground">
            {t(
              'settings.browser.remotePathMappings.openLocallyByDefaultDescription',
              'Clicking a matching link opens the local copy in its default app when it exists, falling back to the remote host otherwise.'
            )}
          </p>
        </div>
        <Switch
          id={`${fieldId}-default-local`}
          checked={openLocallyByDefault}
          onCheckedChange={setOpenLocallyByDefault}
          aria-label={t(
            'settings.browser.remotePathMappings.openLocallyByDefault',
            'Open locally by default'
          )}
        />
      </div>

      {validationError || saveError ? (
        <p role="alert" className="text-xs text-destructive">
          {validationError ?? saveError}
        </p>
      ) : null}

      <div className="flex items-center justify-end gap-2 pt-1">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel} disabled={isSaving}>
          {t('settings.browser.remotePathMappings.cancel', 'Cancel')}
        </Button>
        <Button type="button" variant="default" size="sm" onClick={handleSave} disabled={isSaving}>
          {t('settings.browser.remotePathMappings.save', 'Save')}
        </Button>
      </div>
    </div>
  )
}
