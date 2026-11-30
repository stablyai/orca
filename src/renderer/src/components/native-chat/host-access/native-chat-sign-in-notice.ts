import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { openAntigravitySignInSettings } from '@/components/provider-accounts/open-antigravity-sign-in-settings'
import { agentSessionSetupFor } from '../../../../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import type { AgentSessionAccountKind } from '../../../../../shared/agent-session/failures/agent-session-availability'
import type { AgentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureSentence } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import {
  isNativeChatSignInFailureKind,
  type NativeChatHostSetup,
  type NativeChatSignIn
} from './native-chat-host-setup'

export type NativeChatSignInButton = {
  label: string
  /** Where the press goes: the button's tooltip and accessible description. */
  description: string
  busy: boolean
  onClick: () => void
}

export type NativeChatSignInNoticeView = {
  /** PR 3a neutral state after a sign-in flow was started without affirmative confirmation. */
  unconfirmed: boolean
  button: NativeChatSignInButton | null
  /** Replaces the sentence where Sign in needs a step it can't do itself (transcript row). */
  steps?: string
  /** Muted inline subline for the joined dock card (e.g. Pi/OMP `/login` step). */
  slashCommandStep?: string
  /** Monotonic event counter for failed sign-in launches (live-region announcement trigger). */
  attemptFailedEventId?: number
}

export function nativeChatNotSignedInSentence(agentName: string, t: Translate = translate): string {
  return t('components.native-chat.signInNotice.notSignedIn', "{{agent}} isn't signed in.", {
    agent: agentName
  })
}

export function nativeChatNotSignedInCardTitle(
  agentName: string,
  t: Translate = translate
): string {
  return t('components.native-chat.signInCard.notSignedIn', "{{agent}} isn't signed in", {
    agent: agentName
  })
}

export function nativeChatFinishSignInCardTitle(
  agentName: string,
  t: Translate = translate
): string {
  return t('components.native-chat.signInCard.finishSigningIn', 'Finish signing in to {{agent}}', {
    agent: agentName
  })
}

export function nativeChatSignedInCardTitle(agentName: string, t: Translate = translate): string {
  return t('components.native-chat.signInCard.signedIn', '{{agent}} is signed in', {
    agent: agentName
  })
}

/** The host's words for a not-signed-in failure when they say more than its standard sentence
 *  (a provider's diagnostic, an older host's advice): kept behind Details, never dropped. */
export function nativeChatSignInHostWords(
  text: string | undefined,
  fact: AgentSessionFailureFact,
  agentName: string | undefined
): string | undefined {
  const words = text?.trim()
  if (!words) {
    return undefined
  }
  const context = agentName ? { agentName } : {}
  const standard = (['row', 'rejection'] as const).flatMap((surface) =>
    [context, { ...context, messageSubmitted: false }, { ...context, retryControl: true }].map(
      (wording) => agentSessionFailureSentence(fact, surface, wording)
    )
  )
  return standard.includes(words) ? undefined : words
}

/** The sign-in view for a sign-in failure, or null where this chat has no Sign in action. */
export function nativeChatSignInNoticeView(
  input: {
    kind: string | undefined
    /** Agent id or display name. */
    agent: string | undefined
    account?: AgentSessionAccountKind
    setup: NativeChatHostSetup | null | undefined
  },
  t: Translate = translate
): NativeChatSignInNoticeView | null {
  if (!isNativeChatSignInFailureKind(input.kind, input.setup?.signIn)) {
    return null
  }
  const entry = agentSessionSetupFor(input.agent)
  // Antigravity signs agy in from here where agy's login serves the chat (setup offers it), else
  // Settings has the saved method: a key, gcloud or Enterprise's project.
  if (entry?.agent === 'antigravity' && !input.setup?.signIn) {
    const host = input.setup?.host
    const onHandoff = input.setup?.onExternalSignInHandoff
    return {
      unconfirmed: false,
      button: {
        label: t('accounts.antigravity.signInEllipsis', 'Sign in…'),
        description: t(
          'components.native-chat.signInNotice.opensAntigravitySettings',
          'Opens Settings → Accounts → Antigravity'
        ),
        busy: false,
        onClick: () => {
          onHandoff?.()
          openAntigravitySignInSettings(host)
        }
      }
    }
  }
  const signIn = input.setup?.signIn
  if (!signIn) {
    return null
  }
  // Pi and OMP open their CLI; the user still types its login command there.
  const slashCommand =
    signIn.loginCommand && entry && 'slashCommand' in entry ? entry.slashCommand : null
  return {
    unconfirmed: Boolean(signIn.unconfirmed),
    attemptFailedEventId: signIn.attemptFailedEventId,
    button: {
      label: signIn.signingIn
        ? t('components.native-chat.claudeSignIn.signingIn', 'Signing in…')
        : t('components.native-chat.signInNotice.signIn', 'Sign in'),
      description: signInDescription(entry, signIn, t),
      busy: signIn.signingIn,
      onClick: signIn.signIn
    },
    ...(slashCommand
      ? {
          steps: t(
            'components.native-chat.signInNotice.thenSlashCommand',
            'Sign in, then type {{slashCommand}}.',
            { slashCommand }
          ),
          slashCommandStep: t(
            'components.native-chat.signInCard.thenTypeSlashCommand',
            'Then type {{slashCommand}} in the terminal',
            { slashCommand }
          )
        }
      : {})
  }
}

function signInDescription(
  entry: ReturnType<typeof agentSessionSetupFor>,
  signIn: NativeChatSignIn,
  t: Translate
): string {
  if (entry?.agent === 'antigravity') {
    return t(
      'components.native-chat.signInNotice.signsInAgy',
      'Signs agy in with Google in your browser'
    )
  }
  if (!signIn.loginCommand) {
    return t(
      'components.native-chat.signInNotice.signsInClaudeAccount',
      'Signs in this Claude account'
    )
  }
  // Claude's system login is a wrapper script; name the command the user would recognize.
  const command = entry?.agent === 'claude' ? entry.loginCommand.join(' ') : signIn.loginCommand
  return t('components.native-chat.signInNotice.runsCommand', 'Runs {{command}} in a terminal', {
    command
  })
}
