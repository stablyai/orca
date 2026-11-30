import { translate } from '@/i18n/i18n'
import type { AgentSignInErrorKind } from '../../../../../shared/agent-session/lifecycle/launch/agent-sign-in-contract'

/** A host's sign-in refusal in this window's language. */
export function signInErrorCopy(kind: AgentSignInErrorKind): string {
  switch (kind) {
    case 'shellEnvironment':
      return translate(
        'components.native-chat.signIn.shellEnvironment',
        "Orca couldn't read your shell environment for sign-in. Try again."
      )
    case 'busy':
      return translate(
        'components.native-chat.signIn.busy',
        'Orca is still preparing another sign-in. Try again in a moment.'
      )
    case 'expired':
      return translate(
        'components.native-chat.signIn.expired',
        'Sign-in took too long to start. Try again.'
      )
    case 'gone':
      return translate(
        'components.native-chat.signIn.gone',
        'That sign-in is no longer available — click Sign in again.'
      )
    case 'hostChanged':
      return translate(
        'components.native-chat.signIn.hostChanged',
        'The terminal host changed while sign-in was starting. Try again.'
      )
    case 'unsupported':
      return translate(
        'components.native-chat.signIn.unsupported',
        "This agent can't sign in from here."
      )
  }
}
