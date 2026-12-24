import { describe, expect, it, vi } from 'vitest'
import { getGitCloneFailureMessage } from '../../../../../../shared/git/remotes/git-clone-failure-message'
import { localizeCloneFailureGuidance } from './clone-failure-guidance'

vi.mock('@/i18n/i18n', () => ({
  translate: (key: string) => `[${key}]`
}))

const keyed = (key: string, _fallback: string): string => `[${key}]`
const english = (_key: string, fallback: string): string => fallback

describe('localizeCloneFailureGuidance', () => {
  it.each([
    [
      'Host key verification failed.\nfatal: Could not read from remote repository.',
      'fatal: Could not read from remote repository. [repoClone.guidance.runsOnTargetHost] [repoClone.guidance.untrustedHostKey]'
    ],
    [
      'git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.',
      'fatal: Could not read from remote repository. [repoClone.guidance.runsOnTargetHost] [repoClone.guidance.sshPassphrase]'
    ],
    [
      "fatal: could not read Username for 'https://github.com': terminal prompts disabled",
      "fatal: could not read Username for 'https://github.com': terminal prompts disabled [repoClone.guidance.httpsSignIn]"
    ],
    [
      'ssh: connect to host github.com port 22: Connection timed out\nfatal: Could not read from remote repository.',
      'fatal: Could not read from remote repository. [repoClone.guidance.runsOnTargetHost]'
    ]
  ])(
    "renders each guidance sentence through its key and keeps Git's line (%#)",
    (stderr, expected) => {
      const message = `Clone failed: ${getGitCloneFailureMessage(stderr)}`

      expect(localizeCloneFailureGuidance(message, keyed)).toBe(`Clone failed: ${expected}`)
      // English fallback reproduces the shared message exactly.
      expect(localizeCloneFailureGuidance(message, english)).toBe(message)
    }
  )

  it('localizes guidance inside an IPC-wrapped error', () => {
    const message = `Error invoking remote method 'repos:clone': Error: Clone failed: ${getGitCloneFailureMessage(
      'git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.'
    )}`

    expect(localizeCloneFailureGuidance(message)).toBe(
      "Error invoking remote method 'repos:clone': Error: Clone failed: fatal: Could not read from remote repository. [repoClone.guidance.runsOnTargetHost] [repoClone.guidance.sshPassphrase]"
    )
  })

  it('localizes the sign-in hint as an older remote host still sends it', () => {
    const message =
      "Clone failed: fatal: could not read Username for 'https://github.com': terminal prompts disabled This clone can't ask you to sign in, so Git needs a saved credential for this host on the machine doing the clone (for GitHub, gh auth setup-git). If several accounts are saved, put the one to use in the URL: https://<username>@<host>/<owner>/<repo>.git"

    expect(localizeCloneFailureGuidance(message, keyed)).toBe(
      "Clone failed: fatal: could not read Username for 'https://github.com': terminal prompts disabled [repoClone.guidance.httpsSignIn]"
    )
  })

  it('passes an unrecognised error through untouched', () => {
    const message = "Clone failed: fatal: repository 'https://example.com/o/r.git/' not found"

    expect(localizeCloneFailureGuidance(message, keyed)).toBe(message)
  })
})
