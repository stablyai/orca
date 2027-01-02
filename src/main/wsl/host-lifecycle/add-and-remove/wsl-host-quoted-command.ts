/** Finds the guest command whose raw text a WSL host failure would show the user. */
import { errorMessage } from '#shared/errors/error-message'
import { quotedErrorOf } from '../../../managed-server/activation/orcad-quoted-error'
import { sshFailureChain } from '../../../managed-server/install/orcad-remote-context'
import {
  isSshCommandExitError,
  isSshExecTimeout
} from '../../../ssh/remote-exec/remote-exec-command'

export function wslHostCommandErrors(error: unknown): object[] {
  return sshFailureChain(error)
    .flatMap((node) => [node, ...sshFailureChain(quotedErrorOf(node))])
    .filter(
      (node) => isSshCommandExitError(node) || isSshExecTimeout(node) || isCutOffCommand(node)
    )
}

export function wslHostQuotedCommand(error: unknown): object | undefined {
  const text = errorMessage(error)
  return wslHostCommandErrors(error).find((node) => text.includes(errorMessage(node)))
}

/** The shell it ran in ended under it, as on a terminate: no exit status. */
function isCutOffCommand(node: object): boolean {
  return node instanceof Error && 'stdout' in node && 'exitCode' in node && node.exitCode === null
}
