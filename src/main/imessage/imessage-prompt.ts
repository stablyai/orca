import { randomBytes } from 'node:crypto'
import type { ConnectorPrompt } from '../../shared/connector-prompt-contract'

export function clipIMessage(text: string): string {
  if (Buffer.byteLength(text) <= 4096) {
    return text
  }
  return `${Buffer.from(text)
    .subarray(0, 4050)
    .toString()
    .replace(/\uFFFD$/u, '')}… Open Orca for the rest.`
}

export function imessageChoice(prompt: ConnectorPrompt) {
  if (
    prompt.raisedBy !== 'conversation' ||
    prompt.kind === 'unsupported' ||
    prompt.options.length !== 2
  ) {
    return null
  }
  const code = randomBytes(3).toString('hex').toUpperCase()
  const question =
    prompt.kind === 'approval' ? prompt.summary || `Approve ${prompt.tool}?` : prompt.question
  const text = `${question}\nReply 1 ${code} for ${prompt.options[0].label} or 2 ${code} for ${prompt.options[1].label}.`
  if (Buffer.byteLength(text) > 3500) {
    return null
  }
  return { code, text, prompt, expires: 0 }
}

export function isIMessageStop(text: string): boolean {
  return /^stop$/i.test(text.trim())
}

export function isAsyncIMessagePrompt(p: ReturnType<typeof imessageChoice>): boolean {
  return p?.prompt.kind === 'question' && p.prompt.outlivesTurn === true
}
