import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { getWindowsPathAccess } from '@/lib/files/os-open/windows-path-access'
import { translate } from '@/i18n/i18n'
import { isMissingRuntimePathError } from '../metadata/runtime-file-metadata-client'
import type { RuntimeFileReadArgs } from '../runtime-file-client-types'
import { rangeReadTarget, statRemoteRuntimeFile } from './runtime-file-range-client'
import { HostFileGrantRenewalError, liveGrantId } from './runtime-file-live-grant'
import { toast } from 'sonner'
import { basename } from '@/lib/path'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { useAppStore } from '@/store'
import { startWslHostAndReloadProjects } from '@/runtime/hosts/wsl/wsl-host-user-start'
import { selectStoppedWslDistro } from '@/runtime/hosts/wsl/wsl-host-stopped-status'

type WslHostFileOwner = { owner: ExecutionHostId; distro: string }

function wslHostFileOwner(
  source: Pick<RuntimeFileReadArgs, 'target' | 'connectionId'>
): WslHostFileOwner | null {
  // Why the SSH check: an SSH target behind a host is another machine; its path is not the distro's.
  if (source.target.kind !== 'environment' || source.connectionId) {
    return null
  }
  const owner = toRuntimeExecutionHostId(source.target.environmentId)
  const access = getWindowsPathAccess(owner)
  return access ? { owner, distro: access.wslDistro } : null
}

/** The WSL host owning the file when this Windows desktop runs its distro (D5); else null. */
export function wslHostDefaultAppOwner(
  source: Pick<RuntimeFileReadArgs, 'target' | 'connectionId'>
): ExecutionHostId | null {
  return wslHostFileOwner(source)?.owner ?? null
}

/** The host's distro is stopped: the open refuses and offers Start, never booting it (E9). */
export class WslHostFileOpenStoppedError extends Error {
  constructor(
    readonly environmentId: string,
    readonly distro: string
  ) {
    super(
      translate('components.native-chat.hostOutage.stopped', '{{distro}} is stopped', { distro })
    )
  }
}

/** An in-place open that failed: "couldn't open" titles it, the reason follows, and a stopped distro offers Start. */
export function showWslHostFileOpenFailedToast(error: unknown, name: string): void {
  toast.error(
    translate(
      'auto.components.terminal.pane.TerminalLinkActionPopover.openFailed',
      "Failed to open '{{value0}}'.",
      {
        value0: name
      }
    ),
    {
      description: extractIpcErrorMessage(error, '') || undefined,
      action: wslHostFileOpenToastAction(error)
    }
  )
}

/** The Start offer for a refused open, the same one the stopped terminal and chat cards make. */
export function wslHostFileOpenToastAction(
  error: unknown
): { label: string; onClick: () => void } | undefined {
  if (!(error instanceof WslHostFileOpenStoppedError)) {
    return undefined
  }
  return {
    label: translate('components.native-chat.hostOutage.start', 'Start'),
    // Start is the user's act, so it may boot the distro.
    onClick: () => void startWslHostAndReloadProjects(error.environmentId)
  }
}

/**
 * A link or file on a WSL host whose distro was last seen stopped: returns true, so the caller
 * never asks the host about it (the ask could boot it, E9). With `say`, a toast says so with Start;
 * without, the refusal is silent, as for a click that never claimed a file exists.
 */
export function refuseStoppedWslHostFile(
  source: Pick<RuntimeFileReadArgs, 'target' | 'connectionId'>,
  filePath: string,
  say: boolean
): boolean {
  if (!wslHostFileOwner(source) || source.target.kind !== 'environment') {
    return false
  }
  const { environmentId } = source.target
  const distro = selectStoppedWslDistro(useAppStore.getState(), environmentId)
  if (distro && say) {
    showWslHostFileOpenFailedToast(
      new WslHostFileOpenStoppedError(environmentId, distro),
      basename(filePath)
    )
  }
  return distro !== null
}

function missingFileError(cause: unknown): Error {
  return new Error(
    translate(
      'auto.lib.reveal.in.file.manager.notFound',
      'File not found. It may have been moved or deleted.'
    ),
    { cause }
  )
}

/** Stats the file, renewing an expired grant: either way the host answered, so it is running. */
async function statThroughHost(source: RuntimeFileReadArgs): Promise<void> {
  const remote = rangeReadTarget(source)
  if (!remote) {
    throw new Error('No host address for this file')
  }
  if (remote.grantId === undefined) {
    await statRemoteRuntimeFile(remote)
    return
  }
  await liveGrantId(remote, {
    target: remote.target,
    worktreeId: source.worktreeId ?? '',
    absolutePath: remote.absolutePath
  })
}

/** Opens a WSL host's file via its share once the host answers a stat, so a stopped host never boots (E9); null if not one. */
export async function openWslHostFileInPlace(
  source: RuntimeFileReadArgs,
  isCurrent?: () => boolean
): Promise<boolean | null> {
  const host = wslHostFileOwner(source)
  if (!host || source.target.kind !== 'environment') {
    return null
  }
  const { environmentId } = source.target
  const stoppedDistro = (): string | null =>
    selectStoppedWslDistro(useAppStore.getState(), environmentId)
  // A distro last seen stopped isn't asked at all: the ask could boot it.
  const stopped = stoppedDistro()
  if (stopped) {
    throw new WslHostFileOpenStoppedError(environmentId, stopped)
  }
  try {
    await statThroughHost(source)
  } catch (error) {
    if (isMissingRuntimePathError(error)) {
      throw missingFileError(error)
    }
    const stoppedNow = stoppedDistro()
    if (stoppedNow) {
      throw new WslHostFileOpenStoppedError(environmentId, stoppedNow)
    }
    // The host answered and refused the renewal: its reason, not "couldn't check".
    if (error instanceof HostFileGrantRenewalError) {
      throw error
    }
    throw new Error(
      translate(
        'components.native-chat.hostOutage.unverifiable',
        "Orca couldn't check whether {{distro}} is running",
        { distro: host.distro }
      ),
      { cause: error }
    )
  }
  if (isCurrent && !isCurrent()) {
    return true
  }
  return window.api.shell.openFilePath(source.filePath, host.owner)
}
