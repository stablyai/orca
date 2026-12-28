import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { openAntigravitySignInSettings } from '@/components/provider-accounts/open-antigravity-sign-in-settings'
import { agentSessionSetupFor } from '../../../../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import type { AgentSessionAccountKind } from '../../../../../shared/agent-session/failures/agent-session-availability'
import type { AgentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureSentence } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import { openAgentSettingsAction } from '@/components/settings/navigation/open-agent-settings'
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
  signedIn: boolean
  button: NativeChatSignInButton | null
  /** Replaces the row's usual words where the user needs to know what comes next, so it never hides in a tooltip. */
  steps?: string
}

export function nativeChatNotSignedInSentence(
  agentName: string,
  t: Translate = translate,
  setup?: Pick<
    NativeChatHostSetup,
    'signInAccountLabel' | 'nextAccountLabel' | 'switchedToSignInAccount' | 'hostLabel'
  > | null
): string {
  const account = setup?.signInAccountLabel?.trim()
  if (account) {
    const nextAccount = setup?.nextAccountLabel?.trim()
    // Two logins can share an email; repeating it would read as the same account.
    if (nextAccount && nextAccount !== account) {
      return t(
        'components.native-chat.signInNotice.notSignedInNextAccount',
        '{{account}} is signed out. Your next message uses {{nextAccount}}.',
        { account, nextAccount }
      )
    }
    if (setup?.switchedToSignInAccount) {
      return t(
        'components.native-chat.signInNotice.switchedAccountNotSignedIn',
        'Orca switched this chat to {{account}}, which is signed out.',
        { account }
      )
    }
    return t(
      'components.native-chat.signInNotice.notSignedInOnAccount',
      '{{account}} is signed out.',
      { account }
    )
  }
  const host = setup?.hostLabel?.trim()
  if (host) {
    return t(
      'components.native-chat.signInNotice.notSignedInOnHost',
      "{{agent}} isn't signed in on {{host}}.",
      { agent: agentName, host }
    )
  }
  return t('components.native-chat.signInNotice.notSignedIn', "{{agent}} isn't signed in.", {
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

/** The one action that fixes `kind` on the chat's host, shared by notices and transcript rows. */
export function nativeChatSetupAction(
  kind: string | undefined,
  setup: NativeChatHostSetup | null | undefined,
  t: Translate = translate
): { label: string; primary: true; disabled: boolean; onClick: () => void } | undefined {
  const terminal = setup?.codexTerminal
  if (kind === 'codexClientUnsupported' && terminal) {
    return {
      label: terminal.opening
        ? t('components.native-chat.install.openingCodexTerminal', 'Opening Codex terminal…')
        : t('components.native-chat.install.openCodexTerminal', 'Open Codex in terminal'),
      primary: true,
      disabled: terminal.opening,
      // A bare agent lets the workspace host apply its command override. Never forward the prompt or error.
      onClick: () => void terminal.open('codex')
    }
  }
  const signIn = setup?.signIn
  if (signIn && !signIn.signedIn && isNativeChatSignInFailureKind(kind, signIn)) {
    return {
      label: signIn.signingIn
        ? t('components.native-chat.claudeSignIn.signingIn', 'Signing in…')
        : t('accounts.claude.signIn', 'Sign in'),
      primary: true,
      disabled: signIn.signingIn,
      onClick: signIn.signIn
    }
  }
  const install = setup?.install
  if (install && kind === 'cliMissing') {
    return {
      label:
        install.phase === 'install'
          ? t('components.native-chat.install.cliInstall', 'Install')
          : t('components.native-chat.install.cliRecheck', 'Check again'),
      primary: true,
      disabled: install.busy,
      onClick: install.run
    }
  }
  if (kind === 'agentCommandNotRunnable') {
    return { ...openAgentSettingsAction(setup?.host, t), primary: true }
  }
  return undefined
}

/** The one-line sign-in notice, or null where this chat has no Sign in, so the notice keeps the sentence that says how. */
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
  if (input.kind !== 'notSignedIn') {
    return null
  }
  const entry = agentSessionSetupFor(input.agent)
  // Antigravity signs agy in from here where agy's login serves the chat (setup offers it), else
  // Settings has the saved method: a key, gcloud or Enterprise's project.
  if (entry?.agent === 'antigravity' && !input.setup?.signIn) {
    const host = input.setup?.host
    return {
      signedIn: false,
      button: {
        label: t('accounts.antigravity.signInEllipsis', 'Sign in…'),
        description: t(
          'components.native-chat.signInNotice.opensAntigravitySettings',
          'Opens Settings → Accounts → Antigravity'
        ),
        busy: false,
        onClick: () => openAntigravitySignInSettings(host)
      }
    }
  }
  const signIn = input.setup?.signIn
  if (!signIn) {
    return null
  }
  if (signIn.signedIn) {
    const nextAccount = input.setup?.nextAccountLabel
    return {
      signedIn: true,
      button: null,
      ...(nextAccount
        ? {
            steps: t(
              'components.native-chat.signInNotice.signedInNextAccount',
              'Signed in. Your next message uses {{nextAccount}}.',
              { nextAccount }
            )
          }
        : {})
    }
  }
  // Pi and OMP open their CLI; the user still types its login command there.
  const slashCommand =
    signIn.loginCommand && entry && 'slashCommand' in entry ? entry.slashCommand : null
  return {
    signedIn: false,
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
          // The icon and button say it isn't signed in; one line must fit at the narrowest chat.
          steps: t(
            'components.native-chat.signInNotice.thenSlashCommand',
            'Sign in, then type {{slashCommand}}.',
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
  if (!signIn.loginCommand && entry?.agent === 'codex') {
    return t(
      'components.native-chat.signInNotice.signsInCodexAccount',
      'Signs in this Codex account'
    )
  }
  if (!signIn.loginCommand) {
    return t(
      'components.native-chat.signInNotice.signsInClaudeAccount',
      'Signs in this Claude account'
    )
  }
  // Claude's system login is a wrapper script; name the command the user would recognize if raw.
  const command =
    entry?.agent === 'claude' && signIn.loginCommand.includes('ORCA_CLAUDE_INJECTED_CONFIG_DIR')
      ? entry.loginCommand.join(' ')
      : signIn.loginCommand
  return t('components.native-chat.signInNotice.runsCommand', 'Runs {{command}} in a terminal', {
    command
  })
}
