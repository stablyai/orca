import { randomSecureBytes } from '../../platform/random-secure-bytes'
import { encodeBase64Url } from '../../../../src/shared/text/base64-url'

// Use 32 random base64url bytes: each mount/remount needs a fresh id for the view’s private origin.
const SESSION_ID_BYTES = 32

export function mintShellSessionId(): string {
  return encodeBase64Url(randomSecureBytes(SESSION_ID_BYTES))
}
