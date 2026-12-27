import {
  getSshTargetIdForExecutionHost,
  type ExecutionHostId
} from '../../shared/execution-host/execution-host'
import type { HandlerContext } from '../dispatch/dispatch'
import { resolveCallerLocalPath } from '../../shared/file-access/caller-local-path'
import { getWslCallerDistro } from '../hosts/wsl-caller-distro'
import { RuntimeClientError } from '../runtime/connection/types'

function isAbsoluteServerPath(value: string): boolean {
  return (
    value.startsWith('/') ||
    /^[A-Za-z]:[\\/]/.test(value) ||
    value.startsWith('\\\\') ||
    value.startsWith('//')
  )
}

export function resolveRepoPathArgument(
  inputPath: string,
  cwd: string,
  isRemote: boolean,
  remotePathSubject = 'Remote repo path',
  flagName = '--path'
): string {
  if (!isRemote) {
    return resolveCallerLocalPath(inputPath, cwd, getWslCallerDistro(cwd))
  }
  // The client cwd belongs to a different filesystem from a paired runtime's relative paths.
  if (!isAbsoluteServerPath(inputPath)) {
    throw new RuntimeClientError(
      'invalid_argument',
      `${remotePathSubject} requires ${flagName} to be an absolute path on the remote server.`
    )
  }
  return inputPath
}

export function resolveSetupPathArgument(
  rawPath: string,
  cwd: string,
  client: HandlerContext['client'],
  hostId: ExecutionHostId | undefined,
  subject: string
): string {
  // SSH paths belong to the target filesystem, even when the runtime connection itself is local.
  const pathIsOffClient = client.isRemote || getSshTargetIdForExecutionHost(hostId) !== null
  return resolveRepoPathArgument(rawPath, cwd, pathIsOffClient, subject)
}
