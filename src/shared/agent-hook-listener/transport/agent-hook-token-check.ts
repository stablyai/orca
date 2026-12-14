import { timingSafeEqual } from 'node:crypto'

export function isMatchingAgentHookToken(
  headerValue: string | string[] | undefined,
  expectedToken: string
): boolean {
  if (typeof headerValue !== 'string' || !expectedToken) {
    return false
  }
  const actual = Buffer.from(headerValue, 'utf8')
  const expected = Buffer.from(expectedToken, 'utf8')
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}
