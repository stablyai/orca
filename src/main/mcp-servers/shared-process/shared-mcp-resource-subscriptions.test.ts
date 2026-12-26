import { describe, expect, it } from 'vitest'
import { ErrorCode, McpError, type Result } from '@modelcontextprotocol/sdk/types.js'
import { SharedMcpResourceSubscriptions } from './shared-mcp-resource-subscriptions'

const URI = 'file:///x'
type Method = 'resources/subscribe' | 'resources/unsubscribe'

// A child that watches URI after a subscribe it answered, and stops after an unsubscribe it answered.
function harness() {
  const subscriptions = new SharedMcpResourceSubscriptions(() => true)
  const sent: string[] = []
  let watching = false
  const request = (
    method: Method,
    session: string,
    answer: () => Promise<void> = async () => {}
  ): Promise<Result> =>
    subscriptions.forward({ method, params: { uri: URI } }, session, async () => {
      sent.push(`${session} ${method}`)
      await answer()
      watching = method === 'resources/subscribe'
      return {}
    })!
  return { subscriptions, sent, request, watching: () => watching }
}

const refusal = () => Promise.reject(new McpError(ErrorCode.InternalError, 'busy'))

describe('SharedMcpResourceSubscriptions', () => {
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
