import { getMainHttpClient, setMainHttpClient } from '../network/http-client'
import { describe, expect, it } from 'vitest'
import { LarkRestClient } from './lark-rest-client'
import {
  captureLarkOutboundCheck,
  LarkOwnerRouteRevoked,
  withLarkOutboundGuard
} from './lark-outbound-guard'

// Catch a revoked owner leaking through asynchronous tenant-token lookup, without blocking another sender.
describe('owner outbound transport boundary', () => {
  it('rechecks after authentication awaits and isolates concurrent ordinary sends', async () => {
    const auth = Promise.withResolvers<Response>()
    const entered = Promise.withResolvers<void>()
    const sent: string[] = []
    let allowed = true
    const client = new LarkRestClient({
      appId: 'cli_a1b2c3d4e5f60001',
      appSecret: 'synthetic',
      region: 'lark',
      fetchImpl: async (url, init) => {
        if (String(url).includes('/auth/')) {
          entered.resolve()
          return auth.promise
        }
        sent.push(String(init?.body))
        return new Response(JSON.stringify({ code: 0, data: { message_id: 'om_result' } }))
      }
    })
    const owner = withLarkOutboundGuard(
      () => allowed,
      () =>
        client.sendMessage({
          receiveIdType: 'chat_id',
          receiveId: 'oc_owner',
          msgType: 'text',
          content: { text: 'private owner answer' }
        })
    )
    const refused = expect(owner).rejects.toBeInstanceOf(LarkOwnerRouteRevoked)
    await entered.promise
    const member = client.sendMessage({
      receiveIdType: 'chat_id',
      receiveId: 'oc_member',
      msgType: 'text',
      content: { text: 'member answer' }
    })
    allowed = false
    auth.resolve(
      new Response(JSON.stringify({ code: 0, tenant_access_token: 'fake-token', expire: 7200 }))
    )
    await refused
    await member
    expect(sent).toHaveLength(1)
    expect(sent[0]).toContain('member answer')
    expect(sent[0]).not.toContain('private owner answer')
  })
  it('checks a captured generation after asynchronous proxy readiness, even outside the original async context', async () => {
    const ready = Promise.withResolvers<void>()
    const entered = Promise.withResolvers<void>()
    let allowed = true
    let dispatched = false
    let captured: (() => void) | undefined
    const previous = getMainHttpClient()
    setMainHttpClient({
      proxySession: () => null,
      fetch: async (url, init) => {
        if (url.includes('/auth/')) {
          return new Response(
            JSON.stringify({ code: 0, tenant_access_token: 'fake', expire: 7200 })
          )
        }
        captured = init?.beforeSend
        entered.resolve()
        await ready.promise
        init?.beforeSend?.()
        dispatched = true
        return new Response(JSON.stringify({ code: 0, data: { message_id: 'om_result' } }))
      }
    })
    try {
      const client = new LarkRestClient({
        appId: 'cli_a1b2c3d4e5f60001',
        appSecret: 'synthetic',
        region: 'lark'
      })
      const sending = withLarkOutboundGuard(
        () => allowed,
        () =>
          client.sendMessage({
            receiveIdType: 'chat_id',
            receiveId: 'oc_owner',
            msgType: 'text',
            content: { text: 'private' }
          })
      )
      const blocked = expect(sending).rejects.toBeInstanceOf(LarkOwnerRouteRevoked)
      await entered.promise
      allowed = false
      expect(captureLarkOutboundCheck()).not.toThrow()
      expect(captured).toBeTypeOf('function')
      expect(() => captured!()).toThrow(LarkOwnerRouteRevoked)
      withLarkOutboundGuard(
        () => true,
        () => {
          expect(() => captured!()).toThrow(LarkOwnerRouteRevoked)
        }
      )
      ready.resolve()
      await blocked
      expect(dispatched).toBe(false)
    } finally {
      setMainHttpClient(previous)
    }
  })
})
