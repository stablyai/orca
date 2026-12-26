import { MOBILE_RELAY_CLOSE_CODE } from '../../../../../src/shared/remote-runtime/relay/mobile-relay-close-codes'

const HELD_INVITE_CODES: readonly unknown[] = [
  MOBILE_RELAY_CLOSE_CODE.LIMIT_EXCEEDED,
  // Edges before the busy answer refuse a held invite exactly as they refuse a spent one.
  MOBILE_RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL
]

export const BUSY_RELAY_HELLO = JSON.stringify({
  type: 'relay-hello',
  ok: false,
  code: MOBILE_RELAY_CLOSE_CODE.LIMIT_EXCEEDED
})

/** A relay refusal that may only mean the invite's one try is on another socket. */
export function isRefusedInviteHello(data: unknown): boolean {
  if (typeof data !== 'string') {
    return false
  }
  try {
    const hello: unknown = JSON.parse(data)
    return (
      typeof hello === 'object' &&
      hello !== null &&
      'type' in hello &&
      hello.type === 'relay-hello' &&
      'code' in hello &&
      HELD_INVITE_CODES.includes(hello.code)
    )
  } catch {
    return false
  }
}
