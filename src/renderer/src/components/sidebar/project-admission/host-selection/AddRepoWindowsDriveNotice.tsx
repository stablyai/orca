import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import { addRepoBusyLabels } from '../dialog/add-repo-busy-labels'
import { Button } from '@/components/ui/button'
import type { WslHostWindowsDriveRefusal } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-host-windows-drive-refusal'
import {
  addOnThisComputerLabel,
  wslHostWindowsDriveRefusalCopy
} from '@/lib/workspace/creation/wsl-host-windows-drive-refusal-toast'
import { useTranslate } from '@/i18n/use-translate'
import {
  wslHostWindowsDriveFolderChoiceLabel,
  wslHostWindowsDriveFolderWarning
} from '@/lib/workspace/creation/wsl-host-windows-drive-folder'
import type { WslHostWindowsDriveFolderAdd } from './use-wsl-host-windows-drive-folder-add'

/** Inline, not a toast: the user must act, and toasts above the dialog take no clicks. */
export function AddRepoWindowsDriveNotice({
  refusal,
  onAddOnThisComputer,
  addForAgents = null
}: {
  refusal: WslHostWindowsDriveRefusal
  onAddOnThisComputer: ((windowsPath: string) => void) | null
  /** The explicit agents-only choice on this WSL host; null where it does not apply. */
  addForAgents?: WslHostWindowsDriveFolderAdd | null
}): React.JSX.Element {
  const t = useTranslate()
  const { title, description } = wslHostWindowsDriveRefusalCopy(refusal, t)
  const { windowsPath } = refusal
  return (
    <div
      role="alert"
      className="flex flex-col gap-2 rounded-md border border-border bg-muted/30 px-3 py-2"
    >
      <p className="text-xs font-medium text-destructive">{title}</p>
      <p className="text-[11px] text-muted-foreground">{description}</p>
      {/* A wrong prefill is worse than none: offer the switch only when the drive path is known. */}
      {windowsPath && onAddOnThisComputer ? (
        <Button
          size="sm"
          variant="secondary"
          className="self-start"
          disabled={addForAgents?.busy}
          onClick={() => onAddOnThisComputer(windowsPath)}
        >
          {addOnThisComputerLabel(t)}
        </Button>
      ) : null}
      {windowsPath && addForAgents ? (
        <>
          <p className="text-[11px] text-muted-foreground">{wslHostWindowsDriveFolderWarning(t)}</p>
          <Button
            size="sm"
            variant="outline"
            className="self-start"
            disabled={addForAgents.busy}
            onClick={() => addForAgents.add(windowsPath)}
          >
            {wslHostWindowsDriveFolderChoiceLabel(windowsPath, addForAgents.distro, t)}
          </Button>
          {addForAgents.busy && <DelayedLoadingStatus label={addRepoBusyLabels.openingFolder()} />}
        </>
      ) : null}
    </div>
  )
}
