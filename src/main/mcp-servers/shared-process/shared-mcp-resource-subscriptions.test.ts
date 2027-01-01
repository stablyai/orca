import { describe, expect, it } from 'vitest'
import { ErrorCode, McpError, type Result } from '@modelcontextprotocol/sdk/types.js'
import { SharedMcpResourceSubscriptions } from './shared-mcp-resource-subscriptions'

const URI = 'file:///x'
type Method = 'resources/subscribe' | 'resources/unsubscribe'

// A child that watches URI after a subscribe it answered, and stops after an unsubscribe it answered.
function harness() {
  const subscriptions = new SharedMcpResourceSubscriptions(() => true)
  let watching = false
  const request = (
    method: Method,
    session: string,
    answer: () => Promise<void> = async () => {}
  ): Promise<Result> =>
    subscriptions.forward({ method, params: { uri: URI } }, session, async () => {
      if (method === 'resources/subscribe' && watching) {
        throw new McpError(ErrorCode.InvalidRequest, 'already subscribed')
      }
      await answer()
      watching = method === 'resources/subscribe'
      return {}
    })!
  return { subscriptions, request, watching: () => watching }
}

const refusal = () => Promise.reject(new McpError(ErrorCode.InternalError, 'busy'))

describe('SharedMcpResourceSubscriptions', () => {
  it('waits for the last unsubscribe before asking the child to watch again', async () => {
    const { subscriptions, request, watching } = harness()
    await request('resources/subscribe', 'a')
    const release = Promise.withResolvers<void>()
    const aLeaves = request('resources/unsubscribe', 'a', () => release.promise)
    const bJoins = request('resources/subscribe', 'b')

    release.resolve()
    await Promise.all([aLeaves, bJoins])
    expect([...subscriptions.subscribers(URI)]).toEqual(['b'])
    expect(watching()).toBe(true)
  })

  it('routes updates to the new holder when the child refuses the pending unsubscribe', async () => {
    const { subscriptions, request, watching } = harness()
    await request('resources/subscribe', 'a')
    const aLeaves = request('resources/unsubscribe', 'a', refusal)
    const bJoins = request('resources/subscribe', 'b')

    await expect(aLeaves).rejects.toThrow('busy')
    await bJoins
    expect([...subscriptions.subscribers(URI)]).toEqual(['b'])
    expect(watching()).toBe(true)
  })

  it('releases the child watch when a waiting subscriber aborts and the prior background unsubscribe is refused', async () => {
    const subscriptions = new SharedMcpResourceSubscriptions(() => true)
    let watching = false
    const send = async (method: Method, answer: () => Promise<void> = async () => {}) => {
      if (method === 'resources/subscribe' && watching) {
        throw new McpError(ErrorCode.InvalidRequest, 'already subscribed')
      }
      await answer()
      watching = method === 'resources/subscribe'
      return {}
    }
    await subscriptions.forward({ method: 'resources/subscribe', params: { uri: URI } }, 'a', () =>
      send('resources/subscribe')
    )
    const release = Promise.withResolvers<void>()
    expect(subscriptions.release('a')).toEqual([URI])
    const bgUnsub = subscriptions
      .unsubscribe(URI, () =>
        send('resources/unsubscribe', async () => {
          await release.promise
          return refusal()
        })
      )
      .catch(() => {})

    const controller = new AbortController()
    let retryUnsub: Promise<Result> | undefined
    const bJoins = subscriptions.forward(
      { method: 'resources/subscribe', params: { uri: URI } },
      'b',
      () => send('resources/subscribe'),
      {
        signal: controller.signal,
        unsubscribe: (uri) => {
          retryUnsub = subscriptions.unsubscribe(uri, () => send('resources/unsubscribe'))
        }
      }
    )!
    controller.abort(new Error('cancelled'))
    await expect(bJoins).rejects.toThrow('cancelled')
    release.resolve()
    await bgUnsub
    await Promise.resolve()
    await retryUnsub

    expect(watching).toBe(false)
    await subscriptions.forward({ method: 'resources/subscribe', params: { uri: URI } }, 'c', () =>
      send('resources/subscribe')
    )
    expect([...subscriptions.subscribers(URI)]).toEqual(['c'])
    expect(watching).toBe(true)
  })

  it('never leaves a holder the child does not watch for, whatever answers arrive late', async () => {
    const { subscriptions, request, watching } = harness()
    await request('resources/subscribe', 'a')
    let refuse!: () => void
    const late = new Promise<void>((resolve) => (refuse = resolve)).then(refusal)
    const aLeaves = request('resources/unsubscribe', 'a', () => late)
    const bJoins = request('resources/subscribe', 'b')
    const bLeaves = request('resources/unsubscribe', 'b')
    refuse()
    await expect(aLeaves).rejects.toThrow('busy')
    await Promise.all([bJoins, bLeaves])
    await request('resources/subscribe', 'c')

    expect([...subscriptions.subscribers(URI)]).toEqual(['c'])
    expect(watching()).toBe(true)
  })

  it('keeps Session B subscribed when Session A aborts mid-subscribe, and unsubscribes if A was sole holder', async () => {
    const subscriptions = new SharedMcpResourceSubscriptions(() => true)
    const unsubscribed: string[] = []
    let finishFirst!: () => void
    const controllerA = new AbortController()
    const subA = subscriptions.forward(
      { method: 'resources/subscribe', params: { uri: URI } },
      'a',
      () => new Promise<Result>((resolve) => (finishFirst = () => resolve({}))),
      { signal: controllerA.signal, unsubscribe: (uri) => unsubscribed.push(uri) }
    )!
    const subB = subscriptions.forward(
      { method: 'resources/subscribe', params: { uri: URI } },
      'b',
      () => Promise.resolve({})
    )!

    controllerA.abort(new Error('cancelled'))
    await expect(subA).rejects.toThrow('cancelled')
    finishFirst()
    await expect(subB).resolves.toEqual({})
    expect([...subscriptions.subscribers(URI)]).toEqual(['b'])
    expect(unsubscribed).toEqual([])

    // Sole subscriber aborting cleans up on the child once its in-flight subscribe settles.
    const soleUri = 'file:///sole'
    let finishSole!: () => void
    const controllerSole = new AbortController()
    const sole = subscriptions.forward(
      { method: 'resources/subscribe', params: { uri: soleUri } },
      'c',
      () => new Promise<Result>((resolve) => (finishSole = () => resolve({}))),
      { signal: controllerSole.signal, unsubscribe: (uri) => unsubscribed.push(uri) }
    )!
    controllerSole.abort(new Error('cancelled'))
    await expect(sole).rejects.toThrow('cancelled')
    finishSole()
    await Promise.resolve()
    await Promise.resolve()
    expect(unsubscribed).toEqual([soleUri])
    expect([...subscriptions.subscribers(soleUri)]).toEqual([])
  })
})
