import { mobilePushTokenDigest } from '@orca/test-host/main/runtime/push/push-token-digest'
import { expect, it } from 'vitest'
import { pushTokenDigest } from './mobile-push-registration-operations'

it('names a phone with the digest the host stored at registration', () => {
  for (const [platform, token, digest] of [
    ['ios', 'apns-token-1', 'iCIC5wSQz23UvE4rU1ZIC4yvJd3OMfcRovjxqfPJMOw'],
    ['android', 'fcm:token_1', 'SS6Lo1XdG8iPmaWhLnLp279aZUzyCmkAtS-8tXXZpwg']
  ] as const) {
    expect(pushTokenDigest({ platform, token })).toBe(digest)
    expect(mobilePushTokenDigest({ platform, token })).toBe(digest)
  }
})
