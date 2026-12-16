import { describe, expect, it } from 'vitest'
import { capWeComReplyText, WECOM_REPLY_MAX_BYTES } from './wecom-bridge-delivery'
import { WeComStateStore, defaultWeComStateStorePath } from './wecom-state-store'
import { connectorStateFolder } from '../bots/profile-state-root'

describe('capWeComReplyText', () => {
  it('keeps a long answer inside the platform byte cap on whole characters', () => {
    const text = '🙂'.repeat(8_000)

    const capped = capWeComReplyText(text)

    expect(Buffer.byteLength(capped, 'utf8')).toBeLessThanOrEqual(WECOM_REPLY_MAX_BYTES)
    // No lone surrogate: every character of the cut is a whole emoji.
    expect(Array.from(capped).every((character) => character === '🙂' || character === '…')).toBe(
      true
    )
  })

  it('leaves a short answer exactly as it is', () => {
    expect(capWeComReplyText('All green.')).toBe('All green.')
  })
})

describe('WeCom state path', () => {
  it('lives beside the credentials, so one profile folder keeps both', () => {
    const path = defaultWeComStateStorePath('/tmp/some-user-data')

    expect(path.startsWith(connectorStateFolder('wecom', '/tmp/some-user-data'))).toBe(true)
    expect(new WeComStateStore(path).path).toBe(path)
  })
})
