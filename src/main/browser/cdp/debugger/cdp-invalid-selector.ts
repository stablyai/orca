import { readRecord, readString } from '../input/guest-frame-input-sessions'

/**
 * The page's own complaint about a selector it cannot parse, such as `button:has-text("Save")`.
 * agent-browser takes the thrown error for the element and answers about that: no text, not
 * visible, enabled, all with success.
 */
export function invalidSelectorError(method: string, result: unknown): string | null {
  if (method !== 'Runtime.evaluate') {
    return null
  }
  const exception = readRecord(readRecord(result, 'exceptionDetails'), 'exception')
  if (readString(exception, 'className') !== 'DOMException') {
    return null
  }
  const message = readString(exception, 'description')?.split('\n    at ')[0]
  if (
    message?.startsWith("NamespaceError: Failed to execute 'evaluate' on 'Document':") &&
    message.endsWith(' contains unresolvable namespaces.')
  ) {
    return message
  }
  return message && / is not a valid (selector|XPath expression)\.$/.test(message) ? message : null
}
