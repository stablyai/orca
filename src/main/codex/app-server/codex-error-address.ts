import { readRecord } from './codex-item-field-readers'

const ADDRESS = /((?:http|ws)s?:\/\/)(?:[^\s/?#"<>]*@)?([^\s"<>]+)/gi
const TRAILING = ',;:.)]}'
const PUBLIC_HOST = /^(?:[\w-]+\.)*(?:openai|chatgpt|github)\.com(?:[:/?]|$)/i

/** Error text Orca may keep or show: no address of a user's own provider, and no user, password
 *  or query of any address. */
export function codexErrorText(text: string): string {
  return text.replace(ADDRESS, (_address, scheme: string, rest: string) => {
    let end = rest.length
    // A pattern for this retries at every character, which a long run of dots makes slow.
    while (end > 0 && TRAILING.includes(rest[end - 1]!)) {
      end -= 1
    }
    const address = rest.slice(0, end)
    const kept = PUBLIC_HOST.test(address) ? scheme + address.split('?')[0] : '[address hidden]'
    return kept + rest.slice(end)
  })
}

export function codexErrorWithoutAddress(error: unknown): unknown {
  if (typeof error === 'string') {
    return codexErrorText(error)
  }
  if (Array.isArray(error)) {
    return error.map(codexErrorWithoutAddress)
  }
  return error !== null && typeof error === 'object'
    ? Object.fromEntries(
        Object.entries(error).map(([key, value]) => [key, codexErrorWithoutAddress(value)])
      )
    : error
}

export function codexEventWithoutAddress(method: string, params: unknown): unknown {
  const event = readRecord(params)
  if (method === 'error' && event.error) {
    return { ...event, error: codexErrorWithoutAddress(event.error) }
  }
  const turn = readRecord(event.turn)
  return method === 'turn/completed' && turn.error
    ? { ...event, turn: { ...turn, error: codexErrorWithoutAddress(turn.error) } }
    : params
}
