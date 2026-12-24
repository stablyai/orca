import { translate } from '@/i18n/i18n'
import {
  CLONE_DESTINATION_EXISTS_ADVICE,
  CLONE_DESTINATION_EXISTS_LEAD,
  CLONE_HOST_KEY_TRUST_HINT,
  CLONE_HOST_NOTE,
  CLONE_HTTPS_SIGN_IN_HINT,
  CLONE_SSH_PASSPHRASE_HINT
} from '../../../../../../shared/git/remotes/git-clone-failure-message'

type Translate = (key: string, fallback: string, options?: { path: string }) => string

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
  return localizeDestinationExists(localized, t)
}

// Why: the message embeds the destination path, so match its fixed parts and pass the path through untouched.
function localizeDestinationExists(message: string, t: Translate): string {
  const leadIndex = message.indexOf(CLONE_DESTINATION_EXISTS_LEAD)
  if (leadIndex === -1) {
    return message
  }
  const afterLead = leadIndex + CLONE_DESTINATION_EXISTS_LEAD.length
  const adviceIndex = message.indexOf(CLONE_DESTINATION_EXISTS_ADVICE, afterLead)
  if (adviceIndex === -1) {
    return message
  }
  const target = message.slice(afterLead, adviceIndex)
  let localized: string
  if (target === '') {
    localized = t(
      'repoClone.guidance.destinationNotEmpty',
      'Destination already exists and is not empty. Clone into a different folder name, delete the existing folder, or add the existing repository instead.'
    )
  } else if (target.startsWith(': ') && target.length > 2) {
    localized = t(
      'repoClone.guidance.destinationNotEmptyAtPath',
      'Destination already exists and is not empty: {{path}}. Clone into a different folder name, delete the existing folder, or add the existing repository instead.',
      { path: target.slice(2) }
    )
  } else {
    return message
  }
  const adviceEnd = adviceIndex + CLONE_DESTINATION_EXISTS_ADVICE.length
  return message.slice(0, leadIndex) + localized + message.slice(adviceEnd)
}
