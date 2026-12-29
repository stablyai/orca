import type { Translate } from '@/i18n/use-translate'
import { HOST_COPY, hostCopyEnglish } from '#shared/host-copy/host-copy'

export function retryReasonLabel(reason: string, t: Translate): string | undefined {
  switch (reason) {
    case 'stream_idle_timeout':
      return t('components.native-chat.status.retryReasonStreamIdleTimeout', 'Stream idle timeout')
    case 'request_timed_out':
      return t('components.native-chat.status.retryReasonRequestTimedOut', 'Request timed out')
    case 'connection_refused':
      return t('components.native-chat.status.retryReasonConnectionRefused', 'Connection refused')
    case 'connection_closed':
      return t('components.native-chat.status.retryReasonConnectionClosed', 'Connection closed')
    case 'network_error':
      return t('components.native-chat.status.retryReasonNetworkError', 'Network error')
    default:
      return undefined
  }
}

// Saved rows carry only English. Reword an exact match so extra provider advice survives.
export function antigravityConnectionRetryText(text: string, t: Translate): string | null {
  const match = / attempt ([1-9]\d*) \(([a-z ]+)\)/.exec(text)
  if (!match) {
    return null
  }
  const [, attempt, reason] = match
  if (text !== hostCopyEnglish('antigravityConnectionRetry', { attempt, reason })) {
    return null
  }
  const label = retryReasonLabel(reason.replaceAll(' ', '_'), t)
  return label
    ? t('hostCopy.antigravityConnectionRetry', HOST_COPY.antigravityConnectionRetry, {
        attempt,
        reason: label
      })
    : null
}
