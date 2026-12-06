const COOKIE_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/
const COOKIE_VALUE = /^[\x21-\x7e]*$/

/** Reduce a pasted Cookie header to `name=value; ...`; null when empty or unsafe to send. */
export function normalizeQwenTokenPlanCookieHeader(input: string): string | null {
  if (/[\r\n]/.test(input)) {
    return null
  }
  const pairs: string[] = []
  for (const part of input.replace(/^\s*cookie:\s*/i, '').split(';')) {
    const at = part.indexOf('=')
    if (at <= 0) {
      continue
    }
    const name = part.slice(0, at).trim()
    const value = part.slice(at + 1).trim()
    if (!COOKIE_NAME.test(name) || !COOKIE_VALUE.test(value)) {
      return null
    }
    pairs.push(`${name}=${value}`)
  }
  return pairs.length > 0 ? pairs.join('; ') : null
}

export function readQwenTokenPlanCookieValue(header: string, name: string): string | null {
  for (const pair of header.split('; ')) {
    const at = pair.indexOf('=')
    if (at > 0 && pair.slice(0, at) === name) {
      return pair.slice(at + 1)
    }
  }
  return null
}
