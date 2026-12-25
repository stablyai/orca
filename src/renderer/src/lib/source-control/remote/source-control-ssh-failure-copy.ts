import { translate } from '@/i18n/i18n'
import {
  parseSshGitFailureMessage,
  type SshGitFailure
} from '../../../../../shared/git/remotes/git-ssh-failure'

export function translateSshGitFailureDetail(message: string): string | null {
  const sshFailure = parseSshGitFailureMessage(message)
  return sshFailure && `${sshFailure.cause} ${translateNextStep(sshFailure.failure)}`
}

function translateNextStep(failure: SshGitFailure): string {
  switch (failure) {
    case 'keyRejected':
      return translate(
        'sourceControl.remoteError.ssh.keyRejected',
        "Check that the server accepts your SSH key. If the key has a passphrase, Orca can't ask for it: load the key with ssh-add on the machine that runs Git."
      )
    case 'hostKeyUntrusted':
      return translate(
        'sourceControl.remoteError.ssh.hostKeyUntrusted',
        "Connect once with ssh on the machine that runs Git, and add the server's key to known_hosts only after confirming its fingerprint."
      )
    case 'hostKeyMismatch':
      return translate(
        'sourceControl.remoteError.ssh.hostKeyMismatch',
        "The host's key changed or was revoked. Ask the server's owner for the correct key before you connect again from the machine that runs Git."
      )
  }
}
