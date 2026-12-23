import { MOBILE_RELAY_CLOSE_CODE } from '../../../../../src/shared/remote-runtime/relay/mobile-relay-close-codes'

/** The relay's refusal of a valid credential it cannot take now: another try holds it, or the host is full. */
export function isBusyRelayHello(data: unknown): boolean {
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
      hello.code === MOBILE_RELAY_CLOSE_CODE.LIMIT_EXCEEDED
    )
  } catch {
    return false
  }
}
