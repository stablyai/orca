import { translate } from '@/i18n/i18n'
import {
  CLONE_HOST_KEY_TRUST_HINT,
  CLONE_HOST_NOTE,
  CLONE_HTTPS_SIGN_IN_HINT,
  CLONE_SSH_PASSPHRASE_HINT
} from '../../../../../../shared/git/remotes/git-clone-failure-message'

type Translate = (key: string, fallback: string) => string

// Why: an older remote host (mixed versions are supported) still appends the sign-in hint as #75123 shipped it.
const PREVIOUS_CLONE_HTTPS_SIGN_IN_HINT =
  "This clone can't ask you to sign in, so Git needs a saved credential for this host on the machine doing the clone (for GitHub, gh auth setup-git). If several accounts are saved, put the one to use in the URL: https://<username>@<host>/<owner>/<repo>.git"

// Why: the shared layer appends these sentences in English; swap each for the UI language and leave Git's line untouched.
export function localizeCloneFailureGuidance(message: string, t: Translate = translate): string {
  const httpsSignIn = (): string =>
    t(
      'repoClone.guidance.httpsSignIn',
      "This clone can't ask you to sign in, so Git needs a saved credential for this host on the machine doing the clone (for GitHub, sign in with gh auth login, then run gh auth setup-git). If several accounts are saved, put the one to use in the URL: https://<username>@<host>/<owner>/<repo>.git"
    )
  const guidance: [english: string, localize: () => string][] = [
    [
      CLONE_HOST_NOTE,
      () =>
        t(
          'repoClone.guidance.runsOnTargetHost',
          'The clone runs non-interactively (BatchMode=yes) on the machine that will hold the repository, using the SSH keys and agent on that machine rather than the ones on this computer.'
        )
    ],
    [
      CLONE_SSH_PASSPHRASE_HINT,
      () =>
        t(
          'repoClone.guidance.sshPassphrase',
          'A passphrase-protected key cannot prompt there, so load it into an agent on that machine (ssh-add) and retry.'
        )
    ],
    [
      CLONE_HOST_KEY_TRUST_HINT,
      () =>
        t(
          'repoClone.guidance.untrustedHostKey',
          'It has not trusted this host key yet — connect once from a shell on that machine to record it in its known_hosts.'
        )
    ],
    [CLONE_HTTPS_SIGN_IN_HINT, httpsSignIn],
    [PREVIOUS_CLONE_HTTPS_SIGN_IN_HINT, httpsSignIn]
  ]
  let localized = message
  for (const [english, localize] of guidance) {
    if (localized.includes(english)) {
      localized = localized.split(english).join(localize())
    }
  }
  return localized
}
