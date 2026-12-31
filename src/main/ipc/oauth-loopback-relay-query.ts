import { timingSafeEqual } from 'node:crypto'
import { CONNECTOR_CONNECT_CODE_PATTERN } from '../../../cloud/packages/connector-contract/src/connect-messages'

export type CallbackMode = 'oauth' | 'connector'

function matchesSecret(actual: string | null, expected: string): boolean {
  if (actual === null) {
    return false
  }
  const a = Buffer.from(actual)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

export function isValidCallbackQuery(
  query: URLSearchParams,
  mode: CallbackMode,
  armed: boolean,
  expectedState: string | null
): boolean {
  const names = [...query.keys()]
  if (!armed || new Set(names).size !== names.length) {
    return false
  }
  if (mode === 'connector') {
    const code = query.get('r')
    return (
      expectedState !== null &&
      code !== null &&
      CONNECTOR_CONNECT_CODE_PATTERN.test(code) &&
      matchesSecret(query.get('n'), expectedState)
    )
  }
  return (
    query.has('code') !== query.has('error') &&
    (expectedState === null || matchesSecret(query.get('state'), expectedState))
  )
}
