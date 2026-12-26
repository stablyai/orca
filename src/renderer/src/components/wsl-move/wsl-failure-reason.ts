/** The reason in main's raw failure text, without the internal command that failed. */
import { unwrapIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { sliceAtCodeUnitLimit } from '../../../../shared/text/surrogate-safe-text-slice'

const FAILED_COMMAND = /Command "[\s\S]*" failed \(exit [^)]*\):\s*/
const WSL_ERROR_CODE = /^([\s\S]*?)\s*Error code:\s*(\S+)\s*$/

/** Null when only the command is left: that is internal script text. */
export function wslFailureWithoutCommand(message: string): string | null {
  const reason = message.replace(FAILED_COMMAND, '').trim()
  return reason === '' || reason.includes('Command "') ? null : reason
}

/** WSL's own short reason, e.g. "Catastrophic failure (Wsl/Service/E_UNEXPECTED)". */
export function shortWslFailureReason(message: string): string | null {
  const output = wslFailureWithoutCommand(unwrapIpcErrorMessage(message) ?? message)?.replace(
    /\s+/g,
    ' '
  )
  if (!output) {
    return null
  }
  const coded = WSL_ERROR_CODE.exec(output)
  return sliceAtCodeUnitLimit(coded ? `${coded[1].trim()} (${coded[2]})` : output, 200)
}
