import { unreachableText } from '../../components/feedback/load-error-description'
import { readBotMemberRefusal } from '#shared/bots/sharing/bot-share-role'
import { hostCopyDataCode, hostCopyDataParams } from '#shared/host-copy/host-copy-error'
import { offlineWslRefusalText } from '../../automations/automation-offline-wsl-project-text'
import type { Translate } from '../../i18n/mobile-i18n'
import { hostCopyCodeText } from '../../session/native-chat/host-copy-text'
import { missingMethodText } from './mobile-method-unavailable'
import { RpcRefusedError } from './rpc-refused-error'

// Apply fallback only to host refusals; transport messages, including empty ones, must pass through verbatim.
export function refusedRpcMessageOrFallback(error: unknown, fallback: string): string {
  return (error instanceof Error ? error.message : '') || fallback
}

// Catch interpretation only so transport rejection retains its original identity and delivery-unknown mark.
export function interpretOrThrowRefusalMessage<T>(interpret: () => T, fallback: string): T {
  try {
    return interpret()
  } catch (error) {
    // A host refusal keeps its code and data, so its reader can still word it.
    if (error instanceof RpcRefusedError) {
      throw new RpcRefusedError(error.code, error.message || fallback, error.data)
    }
    throw new Error(refusedRpcMessageOrFallback(error, fallback))
  }
}

// Treat non-string host errors as absent so display consumers never call string methods on malformed values.
export function hostReplyErrorTextOrFallback(value: unknown, fallback: string): string {
  return (typeof value === 'string' ? value : '') || fallback
}

/** A failed host call's words in the phone's language: the host's `data.hostCopy` code when this
 *  reader knows it, else the message as the host sent it, or plain words where the call never got an
 *  answer. Takes a thrown error or a refused reply's `error`. */
export function hostRpcErrorText(error: unknown, t: Translate): string
export function hostRpcErrorText(reply: { message: string; data?: unknown }, t: Translate): string
export function hostRpcErrorText(error: unknown, t: Translate): string {
  if (error instanceof Error) {
    const refusal = error instanceof RpcRefusedError ? error : null
    return (
      missingMethodText(error, t) ??
      (refusal ? null : unreachableText(error.message, t)) ??
      hostErrorWords(error.message, refusal?.data, t)
    )
  }
  if (
    typeof error === 'object' &&
    error !== null &&
    'message' in error &&
    typeof error.message === 'string'
  ) {
    const data = 'data' in error ? error.data : undefined
    return hostErrorWords(error.message, data, t)
  }
  return String(error)
}

/** A Member's refused call (`botMemberRefusalText`) in the phone's language. */
function memberRefusalWords(data: unknown, t: Translate): string | null {
  const refusal = readBotMemberRefusal(data)
  return !refusal
    ? null
    : refusal.admins.length > 0
      ? t('bots.member.askAdmin', 'Only an Admin can do this. Ask {{names}}.', {
          names: refusal.admins.join(t('common.listSeparator', ', '))
        })
      : t('bots.member.adminOnly', 'Only an Admin can do this.')
}

function hostErrorWords(message: string, data: unknown, t: Translate): string {
  return (
    memberRefusalWords(data, t) ??
    hostCopyCodeText(hostCopyDataCode(data), t, hostCopyDataParams(data)) ??
    offlineWslRefusalText(message, t) ??
    message
  )
}
