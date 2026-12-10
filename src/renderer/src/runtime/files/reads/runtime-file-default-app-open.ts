import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { getWindowsPathAccess } from '@/lib/files/os-open/windows-path-access'
import { basename } from '@/lib/path'
import { RuntimeRpcCallError } from '../../rpc/calls/runtime-rpc-result'
import type { RuntimeFileDownloadResult, RuntimeFileReadArgs } from '../runtime-file-client-types'
import {
  hostStreamsGrantedFiles,
  isRenewableGrantError,
  renewRestoredHostFileGrant,
  type TerminalArtifactGrantTarget
} from '../grants/runtime-terminal-artifact-grant'
import {
  rangeReadTarget,
  statRemoteRuntimeFile,
  type RuntimeRemoteFileAddress
} from './runtime-file-range-client'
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

/**
 * The WSL host that owns the file when this Windows desktop runs its distro, so Windows opens the
 * file in place through `\\wsl.localhost` (D5); null for every other owner. A paired client or a
 * web window has no record of the distro, so a host on another machine keeps the download.
 */
export function wslHostDefaultAppOwner(
  source: Pick<RuntimeFileReadArgs, 'target' | 'connectionId'>
): ExecutionHostId | null {
  if (source.target.kind !== 'environment' || source.connectionId) {
    return null
  }
  const owner = toRuntimeExecutionHostId(source.target.environmentId)
  return getWindowsPathAccess(owner) ? owner : null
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
 * False when no app opened it; a cancelled save dialog counts as handled.
 */
export async function openRuntimeFileWithDefaultApp(
  source: RuntimeFileReadArgs,
  { isCurrent = () => true }: { isCurrent?: () => boolean } = {}
): Promise<boolean> {
  const wslHostOwner = wslHostDefaultAppOwner(source)
  if (wslHostOwner) {
    // Main maps the host's Linux path to the distro's share and re-checks that it runs the distro.
    return window.api.shell.openFilePath(source.filePath, wslHostOwner)
  }
  const download = await downloadRuntimeFileToClient(source)
  if (!isCurrent()) {
    return true
  }
  if (!download) {
    return window.api.shell.openFilePath(source.filePath, LOCAL_EXECUTION_HOST_ID)
  }
  if (download.canceled) {
    return true
  }
  return window.api.shell.openFilePath(download.destinationPath, LOCAL_EXECUTION_HOST_ID)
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
  const grant = { target, worktreeId, absolutePath: remote.absolutePath }
  const grantId = await liveGrantId(remote, grant)
  return downloadGrantedRuntimeFile({ ...grant, grantId }, name)
}

/** The tab keeps the grant its read used, which the host expires; a lapsed one is renewed before the save dialog. */
async function liveGrantId(
  remote: RuntimeRemoteFileAddress & { grantId: string },
  grant: TerminalArtifactGrantTarget
): Promise<string> {
  try {
    await statRemoteRuntimeFile(remote)
    return remote.grantId
  } catch (error) {
    // Why: hosts that stream granted chunks but predate their stat can't say; the download will.
    if (error instanceof RuntimeRpcCallError && error.code === 'method_not_found') {
      return remote.grantId
    }
    if (!isRenewableGrantError(error)) {
      throw error
    }
    return renewRestoredHostFileGrant({
      ...grant,
      expectedEnvironmentPairingRevision: remote.expectedEnvironmentPairingRevision
    })
  }
}
