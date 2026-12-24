import React from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { openWslHostsSetting } from '../../../../runtime/hosts/wsl/use-wsl-hosts-enabled'
import {
  getWslHostsTurnedOffLabel,
  getWslHostsTurnOnLabel
} from '../../../sidebar/host-admission/wsl/wsl-host-row-status'
import type { WslHostReadOutage } from '../../../wsl-host-stopped/use-stopped-wsl-host'
import { WslHostStoppedNotice } from '../../../wsl-host-stopped/WslHostStoppedNotice'

type FileExplorerTreeStatusProps = {
  isLoading: boolean
  error: string | null
  isEmpty: boolean
  scopedToFolder?: boolean
  emptyMessage?: string
  /** The workspace's WSL host is turned off: offer the switch instead of a read error. */
  wslHostsTurnedOff?: boolean
  /** The workspace's WSL host is stopped or still connecting: its notice instead of a read error. */
  stoppedWslHost?: WslHostReadOutage | null
  onWslHostStarted?: () => void
  /** A user act's read may be starting this stopped WSL distro: say so instead of a bare spinner. */
  startingWslDistro?: string | null
}

/** How long a WSL root read waits before it says it is starting the distro. */
export const STARTING_WSL_DISTRO_DELAY_MS = 700

/**
 * "Starting <distro>…", mounted only once the read has waited STARTING_WSL_DISTRO_DELAY_MS: a
 * running distro's quick read never flashes it, and nothing takes layout space before then.
 */
export function FileExplorerStartingWslDistro({
  distro,
  strip = false
}: {
  distro: string
  /** Its own row above a shown tree, rather than inline beside the spinner. */
  strip?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const [due, setDue] = React.useState(false)
  React.useEffect(() => {
    const timer = setTimeout(() => setDue(true), STARTING_WSL_DISTRO_DELAY_MS)
    return () => clearTimeout(timer)
  }, [])
  if (!due) {
    return null
  }
  const label = (
    <span
      role="status"
      className={`${strip ? '' : 'ml-2 '}animate-in fade-in-0 motion-reduce:animate-none`}
      data-file-explorer-starting-wsl=""
    >
      {t('fileExplorer.root.startingDistro', 'Starting {{distro}}…', { distro })}
    </span>
  )
  return strip ? <div className="px-2 py-1 text-xs text-muted-foreground">{label}</div> : label
}

/** Treats even an empty error message as a failed read, keeping unreadable directories distinct from empty ones. */
export function FileExplorerTreeStatus({
  isLoading,
  error,
  isEmpty,
  emptyMessage,
  scopedToFolder = false,
  wslHostsTurnedOff = false,
  stoppedWslHost = null,
  onWslHostStarted,
  startingWslDistro = null
}: FileExplorerTreeStatusProps): React.JSX.Element | null {
  const t = useTranslate()
  if (isLoading) {
    return (
      <div className="flex h-full items-center justify-center text-[11px] text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        {startingWslDistro && <FileExplorerStartingWslDistro distro={startingWslDistro} />}
      </div>
    )
  }

  if (error !== null && wslHostsTurnedOff) {
    return (
      <div
        className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center text-[11px] text-muted-foreground"
        data-file-explorer-wsl-hosts-turned-off=""
      >
        <span>{getWslHostsTurnedOffLabel(t)}</span>
        <Button size="xs" onClick={openWslHostsSetting}>
          {getWslHostsTurnOnLabel(t)}
        </Button>
      </div>
    )
  }

  if (error !== null && stoppedWslHost) {
    return (
      <WslHostStoppedNotice
        environmentId={stoppedWslHost.environmentId}
        distro={stoppedWslHost.distro}
        connecting={stoppedWslHost.connecting}
        className="h-full text-[11px]"
        onStarted={onWslHostStarted}
      />
    )
  }

  if (error !== null) {
    return (
      <div className="flex h-full items-center justify-center px-4 text-center text-[11px] text-muted-foreground wrap-anywhere">
        {scopedToFolder
          ? t('fileExplorer.root.folderLoadError', 'Could not load this folder:')
          : t(
              'auto.components.right.sidebar.FileExplorerTreeStatus.c76693e456',
              'Could not load files for this workspace:'
            )}{' '}
        {error}
      </div>
    )
  }

  if (isEmpty) {
    return (
      <div className="flex h-full items-center justify-center px-4 text-center text-[11px] text-muted-foreground">
        {emptyMessage ??
          (scopedToFolder
            ? t('fileExplorer.root.emptyFolder', 'No files in this folder')
            : t(
                'auto.components.right.sidebar.FileExplorerTreeStatus.ce03835e1f',
                'No files in this workspace'
              ))}
      </div>
    )
  }

  return null
}
