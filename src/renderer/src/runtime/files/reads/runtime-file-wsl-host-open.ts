import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { getWindowsPathAccess } from '@/lib/files/os-open/windows-path-access'
import { translate } from '@/i18n/i18n'
import { isMissingRuntimePathError } from '../metadata/runtime-file-metadata-client'
import type { RuntimeFileReadArgs } from '../runtime-file-client-types'
import { rangeReadTarget, statRemoteRuntimeFile } from './runtime-file-range-client'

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

/** Opens a WSL host's file via its share once the host answers a stat, so a stopped host never boots (E9); null if not one. */
export async function openWslHostFileInPlace(source: RuntimeFileReadArgs): Promise<boolean | null> {
  const host = wslHostFileOwner(source)
  if (!host) {
    return null
  }
  const remote = rangeReadTarget(source)
  try {
    if (!remote) {
      throw new Error('No host address for this file')
    }
    await statRemoteRuntimeFile(remote)
  } catch (error) {
    if (isMissingRuntimePathError(error)) {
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
  return window.api.shell.openFilePath(source.filePath, host.owner)
}
