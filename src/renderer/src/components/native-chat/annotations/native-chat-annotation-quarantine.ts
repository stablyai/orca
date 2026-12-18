import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'

function encodeQuarantineKey(key: string): string {
  try {
    return encodeURIComponent(key)
  } catch {
    return encodeURIComponent(JSON.stringify(key))
  }
}

export function readNativeChatAnnotationRecord<T>(
  key: string,
  quarantinePrefix: string,
  validate: (value: unknown) => value is T,
  onQuarantined?: (error?: unknown) => void
): T | undefined {
  const stored = localStorage.getItem(key)
  if (stored === null) {
    return undefined
  }
  let value: unknown
  try {
    value = JSON.parse(stored)
  } catch {
    value = undefined
  }
  if (validate(value)) {
    return value
  }
  // Preserve unreadable data before removing an unchanged active record.
  try {
    localStorage.setItem(
      `${quarantinePrefix}${encodeQuarantineKey(key)}:${createBrowserUuid()}`,
      stored
    )
    if (localStorage.getItem(key) === stored) {
      localStorage.removeItem(key)
    }
    onQuarantined?.()
  } catch (error) {
    onQuarantined?.(error)
  }
  return undefined
}
