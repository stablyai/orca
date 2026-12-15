import { describe, expect, it } from 'vitest'
import { notifyConnectorRepliesFilled } from './connector-replies-filled'

describe('notifyConnectorRepliesFilled', () => {
  it('wakes every connector that posts from the outbox, including a local Weixin host', () => {
    const called: string[] = []
    const host = (name: string) => ({
      repliesFilled: () => {
        called.push(name)
      }
    })
    notifyConnectorRepliesFilled({
      getConnectorCloud: () => host('cloud'),
      telegramHost: host('telegram'),
      larkHost: host('lark'),
      weixin: { service: host('weixin') }
    })
    // A late fill must reach Weixin without another inbound message.
    expect(called).toEqual(['cloud', 'telegram', 'lark', 'weixin'])
  })

  it('skips connectors the host does not have', () => {
    const called: string[] = []
    notifyConnectorRepliesFilled({
      telegramHost: { repliesFilled: () => called.push('telegram') },
      weixin: { service: null }
    })
    expect(called).toEqual(['telegram'])
  })

  it('still wakes the connectors behind one whose wake throws', () => {
    const called: string[] = []
    notifyConnectorRepliesFilled({
      getConnectorCloud: () => ({
        repliesFilled: () => {
          throw new Error('cloud down')
        }
      }),
      weixin: {
        service: {
          repliesFilled: () => called.push('weixin')
        }
      }
    })
    // A late fill reaches Weixin even when an earlier connector's own drain fails.
    expect(called).toEqual(['weixin'])
  })
})
