import type { QueuedEditLeaseLoss } from '../../../../../../src/shared/native-chat/input/queued-messages/queued-message-edit-lease'
import {
  queuedMessageEditableText,
  queuedEditKeptImages
} from '../../../../../../src/shared/native-chat/input/queued-messages/queued-message-edit'
import { agentSessionSendBodyFingerprint } from '../../../../../../src/shared/agent-session/requests/structured-agent-session-send-mutation'
import { createNonSecureContextUuid as createUuidV4 } from '../../../../../../src/shared/identifiers/non-secure-context-uuid'
import { rememberCountedNativeChatToken } from '../../../../../../src/shared/native-chat/input/composer/native-chat-picker-use-lookup'
import { startMobileQueuedEditLease } from './mobile-queued-message-edit-lease'
import { mobileQueuedEditValueKey } from './mobile-queued-message-edit-value'
import {
  mobileNativeChatDraftDestination,
  readMobileNativeChatDraftInputs
} from '../../composer/drafts/mobile-native-chat-draft-inputs'
import {
  seedMobileQueuedEditInputs,
  type MobileQueuedEditDraft as Edit,
  type MobileStructuredQueuedEditArgs
} from './mobile-queued-message-edit-draft'

export function createMobileQueuedEdit(
  args: MobileStructuredQueuedEditArgs,
  messageId: string,
  getClient: () => MobileStructuredQueuedEditArgs['client'],
  onLost: (edit: Edit, loss: QueuedEditLeaseLoss) => void
): Edit | null {
  const { enabled, client, sessionId, sessionKey } = args
  if (!enabled || !client || !sessionId) {
    return null
  }
  const message = args.messages?.find((entry) => entry.messageId === messageId)
  const text = message ? queuedMessageEditableText(message.body) : null
  if (!message || text === null) {
    return null
  }
  const fingerprint = agentSessionSendBodyFingerprint(sessionId, message.body)
  const scopeKey = `queued-edit:${createUuidV4()}`
  seedMobileQueuedEditInputs(scopeKey, message.body)
  // Queuing the message counted its command or skill.
  rememberCountedNativeChatToken(scopeKey, text)
  const edit: Edit = {
    scope: sessionKey,
    client,
    sessionId,
    published: {
      messages: args.messages,
      submissions: args.submissions ?? [],
      cards: args.cards
    },
    scopeKey,
    destination: args.composerScopeKey
      ? mobileNativeChatDraftDestination(args.composerScopeKey)
      : null,
    handBackText: args.appendComposerText?.captureOrigin?.() ?? args.appendComposerText,
    messageId,
    body: message.body,
    text,
    fingerprint,
    uncertain: false,
    baseKey: mobileQueuedEditValueKey(text, readMobileNativeChatDraftInputs(scopeKey)),
    kept: queuedEditKeptImages(message.body).map((entry, index) => ({
      block: entry.block,
      image: readMobileNativeChatDraftInputs(scopeKey).images[index]
    })),
    closed: false,
    pendingClose: false,
    lease: startMobileQueuedEditLease({
      getClient,
      sessionId,
      messageId,
      expectedBodyFingerprint: fingerprint,
      onLost: (loss) => onLost(edit, loss)
    })
  }
  return edit
}
