import { readRecord } from '../../app-server/codex-item-field-readers'

// Codex's own wordings: "…, url: https://host/v1/responses" and "… for url (https://host/…)".
const CALLED_ADDRESS = /(?:, url: | for url \()((?:http|ws)s?:\/\/\S+?)(?=,?(?:\s|$))/g
const OPENAI_ADDRESS = /^\w+:\/\/(?:[\w-]+\.)*(?:openai|chatgpt)\.com(?:[:/)]|$)/

/** Codex names the address a failed request called; the user's own provider's stays out of Orca. */
export function codexErrorWithoutAddress(error: unknown): unknown {
  return Object.fromEntries(
    Object.entries(readRecord(error)).map(([key, value]) => [
      key,
      typeof value === 'string'
        ? value.replace(CALLED_ADDRESS, (text, url: string) =>
            OPENAI_ADDRESS.test(url) ? text : ''
          )
        : value
    ])
  )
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
