import {
  getSshTargetIdForExecutionHost,
  type ExecutionHostId
} from '../../shared/execution-host/execution-host'
import { isWindowsAbsolutePathLike } from '../../shared/file-access/cross-platform-path'
import {
  readTypedWslHostPath,
  withoutPastedWindowsPathWrapping
} from '../../shared/file-access/typed-wsl-host-path'
import { wslDistroWindowsPathAccess } from '../../shared/file-access/windows-path-access'
import { getDefaultUserDataPath } from '../runtime/profile/metadata'
import type { HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'
import { resolveEnvironment } from '../runtime/pairing/environments'
import { readSetupHostId } from './project-host-setup-rpc'

/** `--worktree-base-path` as this computer's WSL host spells it; as typed for every other target. */
export async function resolveWorktreeBasePathArgument(
  typed: string | undefined,
  client: HandlerContext['client'],
  setup: { hostId?: ExecutionHostId; setupId?: string }
): Promise<string | undefined> {
  if (typed === undefined || !isWindowsAbsolutePathLike(withoutPastedWindowsPathWrapping(typed))) {
    return typed
  }
  const distro = await selectedWslHostDistro(client.environmentSelector)
  if (!distro) {
    return typed
  }
  const { hostId, setupId } = setup
  const ownerId = setupId ? await readSetupHostId(client, setupId, hostId) : hostId
  // An SSH setup saved on the WSL host may name a Windows machine's folder.
  if (getSshTargetIdForExecutionHost(ownerId) !== null) {
    return typed
  }
  const read = readTypedWslHostPath(typed, wslDistroWindowsPathAccess(distro))
  if (read.ok) {
    return read.path
  }
  const reason =
    read.rejection.kind === 'other-distro'
      ? `That folder is in ${read.rejection.distro}, not ${distro}.`
      : `That folder is not inside ${distro}.`
  throw new RuntimeClientError(
    'invalid_argument',
    `Invalid --worktree-base-path: ${typed}. ${reason} Use a Linux path, or one under \\\\wsl.localhost\\${distro}.`
  )
}

async function selectedWslHostDistro(selector: string | null): Promise<string | null> {
  if (process.platform !== 'win32' || !selector) {
    return null
  }
  try {
    const { orcadDeployment } = await resolveEnvironment(getDefaultUserDataPath(), selector)
    return orcadDeployment?.kind === 'wsl' ? orcadDeployment.distro : null
  } catch {
    // Not a server this computer saved, such as another computer's WSL host; the call itself reports.
    return null
  }
}
