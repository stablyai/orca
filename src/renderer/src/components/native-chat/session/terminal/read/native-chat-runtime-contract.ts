import type {
  NativeChatAppendedMessages,
  NativeChatReadSessionResult
} from '../../../../../../../preload/api/native-chat/native-chat-api'
import type { NativeChatTurnLifecycle } from '../../../../../../../shared/native-chat/native-chat-types'
import { translate } from '@/i18n/i18n'

export function runtimeNativeChatReadError(): string {
  return translate(
    'components.native-chat.runtime.readError',
    "Couldn't read agent chat from the remote runtime."
  )
}

export function parseRuntimeNativeChatTurnLifecycle(
  value: unknown
): NativeChatTurnLifecycle | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined
  }
  const record = value as Record<string, unknown>
  if (
    (record.state !== 'working' &&
      record.state !== 'completed' &&
      record.state !== 'interrupted') ||
    typeof record.turnId !== 'string' ||
    record.turnId.trim().length === 0 ||
    (record.timestamp !== null &&
      record.timestamp !== undefined &&
      (typeof record.timestamp !== 'number' ||
        !Number.isFinite(record.timestamp) ||
        record.timestamp <= 0))
  ) {
    return undefined
  }
  return {
    state: record.state,
    turnId: record.turnId.trim(),
    // Missing timestamps are valid; normalize them without dropping the lifecycle record.
    timestamp: record.timestamp ?? null
  }
}

export function parseRuntimeNativeChatReadSessionResult(
  value: unknown,
  includeCursor = false
): NativeChatReadSessionResult {
  if (typeof value !== 'object' || value === null) {
    return { error: runtimeNativeChatReadError() }
  }
  const record = value as Record<string, unknown>
  if (Array.isArray(record.messages)) {
    const lifecycle = parseRuntimeNativeChatTurnLifecycle(record.lifecycle)
    return {
      messages: record.messages as NativeChatAppendedMessages,
      ...(includeCursor && typeof record.hasMore === 'boolean' ? { hasMore: record.hasMore } : {}),
      ...(includeCursor &&
      typeof record.beforeOffset === 'number' &&
      Number.isSafeInteger(record.beforeOffset)
        ? { beforeOffset: record.beforeOffset }
        : {}),
      ...(lifecycle ? { lifecycle } : {})
    }
  }
  if (typeof record.error === 'string') {
    return {
      error: record.error,
      ...(record.notFound === true ? { notFound: true } : {})
    }
  }
  return { error: runtimeNativeChatReadError() }
}
