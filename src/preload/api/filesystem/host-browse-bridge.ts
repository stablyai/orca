import { ipcRenderer } from 'electron'
import type {
  HostBrowseEntryResolution,
  HostDirectoryListing
} from '../../../shared/file-listing/host-directory-browse'

export const hostBrowseFsApi = {
  browseHostDir: (args: { dirPath: string }): Promise<HostDirectoryListing> =>
    ipcRenderer.invoke('fs:browseHostDir', args),
  resolveHostBrowseEntry: (args: {
    targetPath: string
    workspaceRoot?: string
  }): Promise<HostBrowseEntryResolution> => ipcRenderer.invoke('fs:resolveHostBrowseEntry', args)
}
