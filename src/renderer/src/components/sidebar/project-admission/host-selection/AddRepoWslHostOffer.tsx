import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { addOnThisComputerLabel } from '@/lib/workspace/creation/wsl-host-windows-drive-refusal-toast'
import { useAppStore } from '@/store/index'
import { appStoreActions } from '@/store/actions'
import type { AddRepoExistingWorkspaceSource } from '../../../../../../shared/telemetry/schemas/telemetry-property-schemas'
import { addWslHostDistro } from '@/runtime/hosts/wsl/add-wsl-host-distro'
import { wslHostAddRefusalMessage } from '@/runtime/hosts/wsl/wsl-host-failure-text'
import {
  acceptWslHostOffer,
  declineWslHostOffer,
  runWslDistroAsHost,
  type WslHostOffer
} from '@/runtime/hosts/wsl/wsl-host-offer-actions'
import { moveWslHostOfferProject } from '../../../wsl-move/wsl-host-offer-move'
import { WslHostSetupFailureButtons } from '../../../wsl-move/WslHostSetupFailureButtons'
import type { WslHostAddResult } from '#shared/remote-runtime/wsl-hosts/wsl-host-types'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { runWithFinally } from '@/lib/run-with-finally'
import { useWslHostAddProgressText } from '@/runtime/hosts/wsl/use-wsl-host-add-progress-text'
import { isWslHostsSettingOn } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-hosts-setting'

/** Inline in the add-project flow: run the `\\wsl.localhost` path's distro as a host instead. */
export function AddRepoWslHostOffer({
  offer,
  addOnNewHost,
  onSettled,
  addLocalPath
}: {
  offer: WslHostOffer
  /** Set while the WSL bridge is offline: adds the folder on the new host, never on this computer. */
  addOnNewHost: (() => Promise<void>) | null
  onSettled: () => void
  addLocalPath: (path: string, source: AddRepoExistingWorkspaceSource) => Promise<unknown>
}): React.JSX.Element {
  const t = useTranslate()
  const [busy, setBusy] = useState<'accept' | 'decline' | null>(null)
  const progress = useWslHostAddProgressText(busy === 'accept' ? offer.distro : null)
  const [error, setError] = useState<string | null>(null)
  const [failure, setFailure] = useState<Extract<WslHostAddResult, { ok: false }> | null>(null)
  const { distro } = offer

  const accept = async (): Promise<void> => {
    setBusy('accept')
    setError(null)
    setFailure(null)
    await runWithFinally(
      async () => {
        try {
          const hostDeps = {
            readWslHostsSetting: () => isWslHostsSettingOn(useAppStore.getState().settings),
            updateSettings: (updates: Partial<GlobalSettings>) =>
              useAppStore.getState().updateSettingsOrThrow(updates),
            addWslHost: addWslHostDistro
          }
          const refusal = addOnNewHost
            ? await runWslDistroAsHost(distro, hostDeps)
            : await acceptWslHostOffer(offer, {
                ...hostDeps,
                addLocalPath: (path, source) => {
                  onSettled()
                  return addLocalPath(path, source)
                },
                moveAddedProject: moveWslHostOfferProject
              })
          if (refusal) {
            setError(wslHostAddRefusalMessage(refusal))
            setFailure(refusal)
          } else {
            await addOnNewHost?.()
          }
        } catch (cause) {
          setError(readIpcErrorDetail(cause) ?? String(cause))
        }
      },
      () => setBusy(null)
    )
  }

  const decline = (): void => {
    setBusy('decline')
    void declineWslHostOffer(offer, {
      updateSettings: (updates) => useAppStore.getState().updateSettings(updates),
      addLocalPath: (path, source) => {
        onSettled()
        return addLocalPath(path, source)
      }
    })
  }

  return (
    <div className="flex flex-col gap-2 rounded-md border border-border bg-muted/30 px-3 py-2">
      <p className="text-xs font-medium">
        {addOnNewHost
          ? t('sidebar.wslHostOffer.hostOnlyTitle', 'Run {{distro}} as a host to add this folder', {
              distro
            })
          : t('sidebar.wslHostOffer.title', 'Run {{distro}} as a host (recommended)', { distro })}
      </p>
      <p className="text-2xs text-muted-foreground">
        {addOnNewHost
          ? t(
              'sidebar.wslHostOffer.hostOnlyWhy',
              'Orca no longer opens WSL folders from Windows. On a host, Git, files and terminals run in Linux.'
            )
          : t(
              'sidebar.wslHostOffer.why',
              'Git, files and terminals then run natively in Linux instead of across the Windows file share.'
            )}
      </p>
      {busy === 'accept' ? (
        <p className="text-2xs text-muted-foreground" aria-live="polite">
          {progress ??
            t(
              'auto.components.sidebar.AddWslHostFormPanel.addingHint',
              'Installing and starting the Orca server in the distro. The first time can take a minute.'
            )}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-2xs text-destructive wrap-anywhere">
          {error}
        </p>
      ) : null}
      {failure ? (
        <WslHostSetupFailureButtons
          refusal={failure}
          onLeave={(openSettings) => {
            appStoreActions.closeModal()
            openSettings()
          }}
        />
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={() => void accept()} disabled={busy !== null}>
          {busy === 'accept' ? <LoadingSpinner className="size-4" /> : null}
          {busy === 'accept'
            ? t('auto.components.sidebar.AddWslHostFormPanel.adding', 'Setting up…')
            : t('sidebar.wslHostOffer.accept', 'Run as host')}
        </Button>
        {addOnNewHost ? null : (
          <Button size="sm" variant="secondary" onClick={decline} disabled={busy !== null}>
            {addOnThisComputerLabel(t)}
          </Button>
        )}
      </div>
    </div>
  )
}
