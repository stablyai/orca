import {
  nativeChatVisualActionText,
  type NativeChatVisualAction
} from '../../../../../../shared/native-chat/visuals/native-chat-visual-action'
import { sendStructuredAgentSessionMessage } from '../../session/structured/delivery/structured-agent-session-message-sender'
import {
  readNativeChatVisual,
  type NativeChatVisualIdentity
} from './native-chat-visual-read-client'

export type NativeChatVisualSendResult =
  | 'recorded'
  | 'unconfirmed'
  | 'returned'
  | 'changed'
  | 'busy'
  | 'failed'
  | 'retired'

export async function sendNativeChatVisualAction({
  identity,
  revision,
  request,
  isCurrent
}: {
  identity: NativeChatVisualIdentity
  revision: string
  request: NativeChatVisualAction
  isCurrent: () => boolean
}): Promise<NativeChatVisualSendResult> {
  let attemptedSend = false
  try {
    const fresh = await readNativeChatVisual(identity, { fresh: true })
    if (!isCurrent()) {
      return 'retired'
    }
    if (!fresh.ok || fresh.document.revision !== revision) {
      return 'changed'
    }
    attemptedSend = true
    const sent = sendStructuredAgentSessionMessage({
      target: identity.target,
      sessionId: identity.sessionId,
      text: nativeChatVisualActionText(identity.file, request),
      delivery: 'queue-if-active',
      callerKeepsText: true
    })
    if (!sent) {
      return 'busy'
    }
    const outcome = await sent.outcome
    return outcome === 'recorded' || outcome === 'unconfirmed' ? outcome : 'returned'
  } catch {
    return attemptedSend ? 'unconfirmed' : 'failed'
  }
}
