import { structuredAgentSessionRequestedDelivery } from '../../queue/structured-agent-session-queue-request'
import type { NativeChatComposerSendIntent } from './native-chat-composer-send-intent'
import type { NativeChatStructuredComposerTransport } from './native-chat-structured-composer-transport'
import { translate } from '@/i18n/i18n'
export function admitNativeChatDelivery(
  structuredTransport: NativeChatStructuredComposerTransport,
  intent: NativeChatComposerSendIntent | undefined,
  hostCommand: boolean
): boolean {
  const deliveryIntent = structuredTransport.queue
    ? structuredAgentSessionRequestedDelivery(
        structuredTransport.queue,
        structuredTransport.isWorking === true,
        intent?.delivery,
        intent?.alternate
      )
    : intent?.delivery
  if (
    !hostCommand &&
    deliveryIntent === 'immediate' &&
    structuredTransport.steerCapability !== 'supported'
  ) {
    structuredTransport.onError(
      translate(
        'components.native-chat.composer.steerUnavailable',
        'This host cannot send drafts immediately yet. Update Orca on this host, or change the Enter action in Chat settings.'
      )
    )
    return false
  }
  if (
    !hostCommand &&
    deliveryIntent === 'queue-if-active' &&
    structuredTransport.queue?.capability !== 'supported'
  ) {
    structuredTransport.onError(
      translate(
        'components.native-chat.composer.queueUnavailable',
        'This host cannot queue drafts yet. Update Orca on this host; your draft has been kept.'
      )
    )
    return false
  }
  return true
}

export function commandAttachmentError(hostCommand: boolean, count: number): string | null {
  return hostCommand && count > 0
    ? translate(
        'components.native-chat.composer.commandAttachmentsUnsupported',
        'Remove attachments before using a chat-session command.'
      )
    : null
}
