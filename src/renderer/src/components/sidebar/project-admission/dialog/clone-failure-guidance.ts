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
  const destination = findDestinationExists(
    message,
    guidance.map(([english]) => english)
  )
  if (destination === 'ambiguous') {
    return message
  }
  if (destination === null) {
    return localizeGuidance(message, guidance)
  }
  // Why: the destination path is the host's text; translate only the guidance around it, never inside it.
  return (
    localizeGuidance(message.slice(0, destination.start), guidance) +
    localizeDestinationExists(destination.path, t) +
    localizeGuidance(message.slice(destination.end), guidance)
  )
}

function localizeGuidance(text: string, guidance: [string, () => string][]): string {
  let localized = text
  for (const [english, localize] of guidance) {
    if (localized.includes(english)) {
      localized = localized.split(english).join(localize())
    }
  }
  return localized
}

type DestinationExistsSpan = { start: number; end: number; path: string | null }

// Why: the message embeds the destination path, which may itself contain the lead or advice text.
// The producer writes the path before its closing advice and appends only guidance sentences after it,
// so the closing advice is the last one; anything else after it means the message is not recognised.
function findDestinationExists(
  message: string,
  guidanceSentences: string[]
): DestinationExistsSpan | 'ambiguous' | null {
  const start = message.indexOf(CLONE_DESTINATION_EXISTS_LEAD)
  if (start === -1) {
    return null
  }
  const afterLead = start + CLONE_DESTINATION_EXISTS_LEAD.length
  const adviceIndex = message.lastIndexOf(CLONE_DESTINATION_EXISTS_ADVICE)
  if (adviceIndex < afterLead) {
    // Only resembles the message (no closing advice); nothing in it is a path to protect.
    return null
  }
  const end = adviceIndex + CLONE_DESTINATION_EXISTS_ADVICE.length
  if (!isGuidanceTail(message.slice(end), guidanceSentences)) {
    return 'ambiguous'
  }
  const target = message.slice(afterLead, adviceIndex)
  if (target === '') {
    return { start, end, path: null }
  }
  if (target.startsWith(': ') && target.length > 2) {
    return { start, end, path: target.slice(2) }
  }
  return 'ambiguous'
}

/** True when the text is empty or only space-separated guidance sentences, as the shared layer appends them. */
function isGuidanceTail(text: string, guidanceSentences: string[]): boolean {
  let rest = text
  while (rest !== '') {
    if (!rest.startsWith(' ')) {
      return false
    }
    rest = rest.slice(1)
    const sentence = guidanceSentences.find((candidate) => rest.startsWith(candidate))
    if (sentence === undefined) {
      return false
    }
    rest = rest.slice(sentence.length)
  }
  return true
}

function localizeDestinationExists(path: string | null, t: Translate): string {
  if (path === null) {
    return t(
      'repoClone.guidance.destinationNotEmpty',
      'Destination already exists and is not empty. Clone into a different folder name, delete the existing folder, or add the existing repository instead.'
    )
  }
  return t(
    'repoClone.guidance.destinationNotEmptyAtPath',
    'Destination already exists and is not empty: {{path}}. Clone into a different folder name, delete the existing folder, or add the existing repository instead.',
    { path }
  )
}
