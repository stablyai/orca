import { randomBytes } from 'node:crypto'

let messageTimestamp = 0
let messageCounter = 0
export function nextOpenCodeMessageId(): string {
  const now = Date.now()
  messageCounter = now === messageTimestamp ? messageCounter + 1 : 1
  messageTimestamp = now
  const time = BigInt.asUintN(48, BigInt(now) * 4096n + BigInt(messageCounter))
  const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
  const suffix = Array.from(randomBytes(14), (byte) => alphabet[byte % 62]).join('')
  return `msg_${time.toString(16).padStart(12, '0')}${suffix}`
}
