// A not-signed-in notice's Sign in: a managed Claude or Codex account signs in again on its host through
// the Accounts sheet; the agent's own login runs its login command in a host terminal.
import type { AgentSessionFailureFact } from '../../../../../../src/shared/agent-session/failures/agent-session-failure'
import { agentSessionNotSignedInHostAgentName } from '../../../../../../src/shared/agent-session/failures/agent-session-availability-sentences'
import {
  agentSessionSetupFor,
  agentSessionSignInCommand
} from '../../../../../../src/shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import type { Translate } from '../../../../i18n/mobile-i18n'
import type { MobileNativeChatNoticeView } from './mobile-native-chat-notice-context'

export function nativeChatNoticeSignIn(input: {
  /** The row's unresolved not-signed-in failure, or null. */
  failure: AgentSessionFailureFact | null
  rowId: string | undefined
  names: MobileNativeChatNoticeView
  lineText: string
  failureDetail: string | undefined
  t: Translate
}): {
  signIn: { onPress: () => void; hint: string } | null
  shownText: string
  detail: string | undefined
  /** This row's Sign in finished: it reads as settled, as desktop's notice does. */
  signedIn: boolean
} {
  const { failure, names, lineText, failureDetail, rowId, t } = input
  const hostAgentName = failure ? agentSessionNotSignedInHostAgentName(lineText) : undefined
  const agentName = hostAgentName ?? names.agentName
  const failureWords = failureDetail?.trim() !== lineText.trim() ? failureDetail : undefined
  const storedText =
    failure && hostAgentName === undefined && lineText.trim() !== '' ? lineText.trim() : undefined
  const historicalNotice =
    failure !== null &&
    (storedText !== undefined || (hostAgentName !== undefined && hostAgentName !== names.agentName))
  if (historicalNotice) {
    const shownText =
      storedText ??
      t('chat.notice.notSignedIn', "{{agent}} isn't signed in.", {
        agent: agentName ?? ''
      })
    const hostWords =
      storedText !== undefined || lineText.trim() === shownText ? undefined : lineText
    return {
      signIn: null,
      shownText,
      detail:
        [hostWords, failureWords].filter((words): words is string => Boolean(words)).join('\n\n') ||
        undefined,
      signedIn: false
    }
  }
  const managedAgent =
    failure?.account === 'managed' ? agentSessionSetupFor(agentName)?.agent : undefined
  const accountSignIn = names.accountSignIn
  const onHost =
    accountSignIn && (managedAgent === 'claude' || managedAgent === 'codex')
      ? () => accountSignIn.signIn(managedAgent, rowId)
      : null
  const command =
    failure && !onHost
      ? agentSessionSignInCommand(agentName, { account: failure.account, remote: true })
      : null
  const runInTerminal = names.onRunInTerminal
  if (onHost && rowId !== undefined && accountSignIn?.signedInRow === rowId) {
    return {
      signIn: null,
      shownText: t('chat.notice.signedInSendAgain', 'Signed in. Send again.'),
      detail: undefined,
      signedIn: true
    }
  }
  if (!onHost) {
    return {
      signIn:
        command && runInTerminal
          ? {
              onPress: () => runInTerminal(command),
              hint: t(
                'chat.notice.signInHint',
                'Opens a terminal on the computer running this chat'
              )
            }
          : null,
      shownText: lineText,
      detail: failureWords,
      signedIn: false
    }
  }
  // One sentence says what's wrong; the host's longer words stay under Details.
  const shownText = t('chat.notice.notSignedIn', "{{agent}} isn't signed in.", {
    agent: agentName ?? ''
  })
  const hostWords = lineText.trim() === shownText ? undefined : lineText
  return {
    signIn: {
      onPress: onHost,
      hint: t(
        'chat.notice.signInAccountHint',
        'Signs this account in again on the computer running this chat'
      )
    },
    shownText,
    detail:
      [hostWords, failureWords].filter((words): words is string => Boolean(words)).join('\n\n') ||
      undefined,
    signedIn: false
  }
}
