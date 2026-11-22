// Orca Cloud on a chat's sign-in notice: its words when the agent signs in on the strip or inside the
// workspace, and the generic setup and recovery actions only when that doesn't apply.
import type { Translate } from '@/i18n/use-translate'
import type { NativeChatTextBlock } from '../../../../../../shared/native-chat/native-chat-types'
import {
  cloudChatSignInContent,
  useCloudChatHost,
  useCloudChatSignInInside
} from '../../../agent-sign-in-strip/cloud-chat-sign-in-notice'
import { NativeChatSetupButton } from '../../host-access/NativeChatSetupButton'
import { NativeChatNoticeAuthRecovery } from '../../antigravity-auth/NativeChatAntigravityAuthRecovery'

type NoticeSignIn = {
  /** The notice's text in place of the default; undefined keeps it. */
  text: string | undefined
  /** An Orca Cloud chat signs in on its strip or inside the chat, so the generic actions hide. */
  hidesActions: boolean
  /** Words for the setup button, for an agent signed in inside the workspace. */
  actionLabel: string | undefined
}

/** Call at the top of the row (a hook); resolve once the failure is known. */
export function useNoticeSignIn(
  agentName: string | undefined
): (failureKind: string | undefined, t: Translate) => NoticeSignIn {
  const cloudHost = useCloudChatHost()
  const signInInside = useCloudChatSignInInside(agentName)
  return (failureKind, t) => {
    const inside = failureKind === 'notSignedIn' ? signInInside : null
    const cloud = cloudChatSignInContent(cloudHost, failureKind, agentName, t, inside)
    return {
      text: cloud ?? inside?.text,
      hidesActions: Boolean(cloud),
      actionLabel: inside?.actionLabel
    }
  }
}

export function NoticeSetupButton({
  signIn,
  failureKind,
  rowId
}: {
  signIn: NoticeSignIn
  failureKind: string | undefined
  rowId: string | undefined
}): React.JSX.Element | null {
  return signIn.hidesActions ? null : (
    <NativeChatSetupButton failureKind={failureKind} rowId={rowId} label={signIn.actionLabel} />
  )
}

export function NoticeAuthRecovery({
  signIn,
  block,
  agentName
}: {
  signIn: NoticeSignIn
  block: NativeChatTextBlock
  agentName: string | undefined
}): React.JSX.Element | null {
  return signIn.hidesActions ? null : (
    <NativeChatNoticeAuthRecovery block={block} agentName={agentName} />
  )
}
