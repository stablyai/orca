import { useContext } from 'react'
import { useHostProfile } from '../host-catalog/use-host-profile'
import { useHostDisplay } from '../host-descriptors/use-host-display'
import type { Translate } from '../i18n/mobile-i18n'
import { WorkspaceServerContext } from '../worktree/execution-hosts/workspace-server-context'

/** The computer that holds the workspace's files: its server, else the paired host; null when unnamed. */
export function useFilesComputerName(hostId: string): string | null {
  const serverName = useContext(WorkspaceServerContext)?.name?.trim()
  const profile = useHostProfile(hostId)
  const display = useHostDisplay(profile)
  if (serverName) {
    return serverName
  }
  return profile ? display.title : null
}

export function changedOnComputerText(computer: string | null, t: Translate): string {
  return computer
    ? t('files.filePreviewScreen.changedOnComputer', 'Changed on {{computer}}', { computer })
    : t('files.filePreviewScreen.changedSinceOpened', 'Changed since you opened it')
}
