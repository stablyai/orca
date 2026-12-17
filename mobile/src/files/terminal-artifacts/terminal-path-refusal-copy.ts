import { SSH_OUTSIDE_WORKSPACE_UNSUPPORTED_MESSAGE } from '../../../../src/shared/terminal/runtime-terminal-file-path'
import { translate } from '../../i18n/mobile-i18n'

/** The host words its refusals in English; the one a person can act on is shown in their language. */
export function terminalPathRefusalCopy(message: string): string {
  return message.trim() === SSH_OUTSIDE_WORKSPACE_UNSUPPORTED_MESSAGE
    ? translate(
        'files.fileTap.sshOutsideWorkspace',
        "Files outside an SSH workspace can't be opened on your phone yet"
      )
    : message
}
