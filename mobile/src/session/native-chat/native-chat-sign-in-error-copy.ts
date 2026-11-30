import { translate } from '../../i18n/mobile-i18n'
import type { AgentSignInErrorKind } from '../../../../src/shared/agent-session/lifecycle/launch/agent-sign-in-contract'

/** A host's sign-in refusal in the phone's language. */
export function signInErrorCopy(kind: AgentSignInErrorKind): string {
  switch (kind) {
    case 'shellEnvironment':
      return translate(
        'chat.signIn.shellEnvironment',
        "Orca couldn't read your shell environment for sign-in. Try again."
      )
    case 'busy':
      return translate(
        'chat.signIn.busy',
        'Orca is still preparing another sign-in. Try again in a moment.'
      )
    case 'expired':
      return translate('chat.signIn.expired', 'Sign-in took too long to start. Try again.')
    case 'gone':
      return translate(
        'chat.signIn.gone',
        'That sign-in is no longer available — tap Sign in again.'
      )
    case 'hostChanged':
      return translate(
        'chat.signIn.hostChanged',
        'The terminal host changed while sign-in was starting. Try again.'
      )
    case 'unsupported':
      return translate('chat.signIn.unsupported', "This agent can't sign in from here.")
  }
}
