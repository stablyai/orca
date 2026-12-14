import { describe, expect, it } from 'vitest'
import {
  parseWeixinConversationExternalId,
  parseWeixinDeliveryId,
  weixinConversationExternalId,
  weixinDeliveryId
} from './weixin-addressing'

describe('Weixin conversation ids', () => {
  it('round-trips ids that contain the separator', () => {
    // encodeURIComponent escapes ':' as %3A; verified by round trip rather than assumption.
    expect(encodeURIComponent('account:user')).toBe('account%3Auser')
    const ref = { ilinkBotId: 'ilink:1', userId: 'wxid_a:b' }
    const externalId = weixinConversationExternalId(ref)
    expect(externalId).toBe('weixin:ilink%3A1:wxid_a%3Ab')
    expect(parseWeixinConversationExternalId(externalId)).toEqual(ref)
  })

  it('round-trips a delivery id and keeps the message key intact', () => {
    const deliveryId = weixinDeliveryId('ilink:1', 'm:501')
    expect(deliveryId).toBe('wx:ilink%3A1:m:501')
    expect(parseWeixinDeliveryId(deliveryId)).toEqual({
      ilinkBotId: 'ilink:1',
      messageKey: 'm:501'
    })
    expect(parseWeixinDeliveryId(weixinDeliveryId('ilink-1', 'c:client-9'))).toEqual({
      ilinkBotId: 'ilink-1',
      messageKey: 'c:client-9'
    })
  })

  it('reads anything that is not one of our deliveries as unknown', () => {
    expect(parseWeixinDeliveryId('d-1')).toBeNull()
    expect(parseWeixinDeliveryId('typed-in-orca-1')).toBeNull()
    expect(parseWeixinDeliveryId('wx:only-account')).toBeNull()
    expect(parseWeixinConversationExternalId('weixin:ilink-1')).toBeNull()
    expect(parseWeixinConversationExternalId('slack:ilink-1:user')).toBeNull()
  })
})
