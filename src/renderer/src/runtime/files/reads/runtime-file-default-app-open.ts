import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { showDownloadedFileToast } from '@/lib/files/download/downloaded-file-toast'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { openWslHostFileInPlace, wslHostDefaultAppOwner } from './runtime-file-wsl-host-open'
import { basename } from '@/lib/path'
import type { RuntimeFileDownloadResult, RuntimeFileReadArgs } from '../runtime-file-client-types'
import { hostStreamsGrantedFiles } from '../grants/runtime-terminal-artifact-grant'
import { rangeReadTarget, type RuntimeRemoteFileAddress } from './runtime-file-range-client'
import { liveGrantId } from './runtime-file-live-grant'
import {
  downloadGrantedRuntimeFile,
  downloadRemoteRuntimeFile
} from './runtime-remote-file-download'

/** True when this client's OS can open the file in place; any other file is downloaded first. */
export function isClientLocalRuntimeFile(
  source: Pick<RuntimeFileReadArgs, 'target' | 'connectionId'>
): boolean {
  return source.target.kind === 'local' && !source.connectionId
}

/** True when this client's default app opens the file without downloading a copy first. */
export function opensRuntimeFileInPlace(
  source: Pick<RuntimeFileReadArgs, 'target' | 'connectionId'>
): boolean {
  return isClientLocalRuntimeFile(source) || wslHostDefaultAppOwner(source) !== null
}

/** Saves an SSH or paired-host file to a path the user picks; null for a file already on this client. */
export async function downloadRuntimeFileToClient(
  source: RuntimeFileReadArgs
): Promise<RuntimeFileDownloadResult | null> {
  const { filePath, connectionId } = source
  const remote = rangeReadTarget(source)
  if (remote) {
    return downloadPairedHostFile(source, remote)
  }
  return connectionId ? window.api.fs.downloadFile({ filePath, connectionId }) : null
}

/**
 * Opens a file with this client's default app, on the route it was read from. The OS can only
 * launch a local file, so an SSH or paired-host file is downloaded to a path the user picks first;
 * a WSL host's file on this Windows desktop opens in place.
 * In a browser tab the file is downloaded instead.
 * False when no app opened it; a cancelled save dialog counts as handled.
 */
export async function openRuntimeFileWithDefaultApp(
  source: RuntimeFileReadArgs,
  { isCurrent = () => true }: { isCurrent?: () => boolean } = {}
): Promise<boolean> {
  const openedInPlace = await openWslHostFileInPlace(source)
  if (openedInPlace !== null) {
    return openedInPlace
  }
  // A browser tab has no default app; handing the file to the browser is the nearest it can do.
  if (isWebClientLocation()) {
    return downloadToBrowser(source, isCurrent)
  }
  const download = await downloadRuntimeFileToClient(source)
  if (!isCurrent()) {
    return true
  }
  if (!download) {
    return (await window.api.shell.openFilePath(source.filePath, LOCAL_EXECUTION_HOST_ID)) === true
  }
  if (download.canceled) {
    return true
  }
  return (
    (await window.api.shell.openFilePath(download.destinationPath, LOCAL_EXECUTION_HOST_ID)) ===
    true
  )
}

async function downloadToBrowser(
  source: RuntimeFileReadArgs,
  isCurrent: () => boolean
): Promise<boolean> {
  const download = await downloadRuntimeFileToClient(source)
  if (!download) {
    return false
  }
  if (!download.canceled && isCurrent()) {
    showDownloadedFileToast(download.destinationPath)
  }
  return true
}

async function downloadPairedHostFile(
  source: RuntimeFileReadArgs,
  remote: RuntimeRemoteFileAddress
): Promise<RuntimeFileDownloadResult> {
  const name = basename(source.filePath) || source.filePath
  // rangeReadTarget refuses a paired-host read without its worktree.
  const worktreeId = source.worktreeId ?? ''
  const { target } = remote
  if (remote.grantId === undefined) {
    const { worktree: worktreeSelector, relativePath } = remote
    return downloadRemoteRuntimeFile({ target, worktreeId, worktreeSelector, relativePath }, name)
  }
  if (!(await hostStreamsGrantedFiles(target.environmentId))) {
    throw new Error(
      'Downloading this file requires a newer Orca server. Update the server and try again.'
    )
  }
  const grant = {
    target,
    worktreeId,
    absolutePath: remote.absolutePath,
    expectedEnvironmentPairingRevision: remote.expectedEnvironmentPairingRevision
  }
  const grantId = await liveGrantId(remote, grant)
  return downloadGrantedRuntimeFile({ ...grant, grantId }, name)
}
