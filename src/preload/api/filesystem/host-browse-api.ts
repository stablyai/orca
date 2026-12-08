import type {
  HostBrowseEntryResolution,
  HostDirectoryListing
} from '../../../shared/file-listing/host-directory-browse'

export type HostBrowseFsApi = {
  /** Desktop-only names listing for the Explorer's Host mode; never widens path grants. */
  browseHostDir?: (args: { dirPath: string }) => Promise<HostDirectoryListing>
  /** Desktop-only; classifies a host path against the workspace without granting access. */
  resolveHostBrowseEntry?: (args: {
    targetPath: string
    workspaceRoot?: string
  }) => Promise<HostBrowseEntryResolution>
}
