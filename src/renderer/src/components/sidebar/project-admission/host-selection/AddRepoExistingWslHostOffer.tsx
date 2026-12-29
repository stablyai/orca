import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import { addOnThisComputerLabel } from '@/lib/workspace/creation/wsl-host-windows-drive-refusal-toast'

/** Inline in the add-project flow: the `\\wsl.localhost` path's distro already runs as a host. */
export function AddRepoExistingWslHostOffer({
  distro,
  hostOnly,
  onAddOnHost,
  onAddOnThisComputer
}: {
  distro: string
  /** The WSL bridge is offline, so this computer can't take the folder. */
  hostOnly: boolean
  onAddOnHost: () => Promise<void>
  onAddOnThisComputer: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [busy, setBusy] = useState(false)

  const addOnHost = (): void => {
    setBusy(true)
    void onAddOnHost().finally(() => setBusy(false))
  }

  return (
    <div className="flex flex-col gap-2 rounded-md border border-border bg-muted/30 px-3 py-2">
      <p className="text-xs font-medium">
        {hostOnly
          ? t(
              'sidebar.wslHostOffer.hostOnlyExistingTitle',
              'Add this folder on the {{distro}} host',
              {
                distro
              }
            )
          : t('sidebar.wslHostOffer.existingTitle', 'Add on the {{distro}} host (recommended)', {
              distro
            })}
      </p>
      <p className="text-2xs text-muted-foreground">
        {hostOnly
          ? t(
              'sidebar.wslHostOffer.hostOnlyExistingWhy',
              'Orca no longer opens WSL folders from Windows.'
            )
          : t(
              'sidebar.wslHostOffer.existingWhy',
              '{{distro}} already runs as a host, so Git, files and terminals run natively in Linux instead of across the Windows file share.',
              { distro }
            )}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={addOnHost} disabled={busy}>
          {busy ? <LoadingSpinner className="size-4" /> : null}
          {t('sidebar.wslHostOffer.existingAccept', 'Add on host')}
        </Button>
        {hostOnly ? null : (
          <Button size="sm" variant="secondary" onClick={onAddOnThisComputer} disabled={busy}>
            {addOnThisComputerLabel(t)}
          </Button>
        )}
      </div>
    </div>
  )
}
