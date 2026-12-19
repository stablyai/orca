import { createHmac, timingSafeEqual } from 'node:crypto'

// Slack's documented replay window.
const MAX_AGE_SECONDS = 300

/** Checks `x-slack-signature` over the raw, unparsed request body. */
export function verifySlackSignature(request: {
  signingSecret: string
  timestamp: string
  signature: string
  body: string
  nowSeconds?: number
}): boolean {
  const { signingSecret, timestamp, signature, body } = request
  const now = request.nowSeconds ?? Date.now() / 1000
  if (!signingSecret || !/^\d+$/.test(timestamp)) {
    return false
  }
  if (Math.abs(now - Number(timestamp)) > MAX_AGE_SECONDS) {
    return false
  }
  const expected = Buffer.from(
    `v0=${createHmac('sha256', signingSecret).update(`v0:${timestamp}:${body}`).digest('hex')}`
  )
  const actual = Buffer.from(signature)
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}
