import { expect, it } from 'vitest'
import type { CodexAppServerConnection } from '../codex-app-server-connection-types'
import { CodexSharedServerPool } from './codex-shared-server-pool'
import {
  chat,
  fakeCodex,
  launch,
  startThread,
  withKnownVersion
} from './codex-shared-server-pool-fixture'

async function pair(wrap: (server: CodexAppServerConnection) => void) {
  const { connect, servers } = fakeCodex()
  const pool = withKnownVersion(
    new CodexSharedServerPool(
      async (spec, handlers) => {
        const server = await connect(spec, handlers)
        wrap(server)
        return server
      },
      async () => true,
      () => undefined
    )
  )
  const client = chat()
  const creator = await pool.open(launch(), client.handlers, {
    sessionId: 'creator',
    skillRoots: []
  })
  const peer = await pool.open(launch(), {}, { sessionId: 'peer', skillRoots: [] })
  expect(servers).toHaveLength(1)
  return { creator, peer, client, server: servers[0] }
}

function withFork(reply: (server: CodexAppServerConnection) => Promise<unknown>) {
  return pair((physical) => {
    const request = physical.request
    physical.request = async (method, params, options) => {
      if (method !== 'thread/fork') {
        return request(method, params, options)
      }
      const result = await reply(physical)
      options?.onReply?.(result)
      return result
    }
  })
}

it.each([undefined, 'other'])(
  'never routes buffered frames from a rejected fork (attachment: %s)',
  async (attachedToThreadId) => {
    let child = ''
    const { creator, peer, client, server } = await withFork(async (physical) => {
      // The physical open announces the child before its malformed reply.
      child = await startThread(physical)
      return { thread: { id: child, attachedToThreadId } }
    })
    await creator.request('thread/fork', { threadId: 'parent', attachToSource: true })
    expect(client.notifications).toEqual([])
    expect(server.hasWriter(child)).toBe(false)
    await creator.close()
    expect(creator.closeResult?.tree).toBe('exited')
    peer.markOutdated?.()
    await peer.close()
  }
)

it('keeps existing writers when a rejected reply names a thread already in use', async () => {
  let child = ''
  const { creator, peer, server } = await withFork(async () => ({ thread: { id: child } }))
  const mine = await startThread(creator)
  const theirs = await startThread(peer)
  for (const id of [mine, theirs]) {
    child = id
    await creator.request('thread/fork', { threadId: 'parent', attachToSource: true })
    expect(server.hasWriter(id)).toBe(true)
  }
  await creator.close()
  expect(server.hasWriter(mine)).toBe(false)
  expect(server.hasWriter(theirs)).toBe(true)
  peer.markOutdated?.()
  await peer.close()
})

it('does not reclaim an unsubscribed source from an older close snapshot', async () => {
  const listed = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  const { creator, peer, server } = await pair((physical) => {
    const request = physical.request
    physical.request = async (method, params, options) => {
      if (method === 'thread/unsubscribe') {
        await listed.promise
      }
      const result = await request(method, params, options)
      if (method === 'thread/loaded/list') {
        listed.resolve()
        await resume.promise
      }
      return result
    }
  })
  const source = await startThread(creator)
  const cleanup = creator.request('thread/unsubscribe', { threadId: source })
  const closing = creator.close()
  expect(await cleanup).toEqual({ status: 'unsubscribed' })
  creator.releaseDispatchParent?.(source)
  resume.resolve()
  expect(await closing).toBe(true)
  expect(creator.closeResult?.tree).toBe('exited')
  expect(
    server.requests.filter(
      (r) => r.method === 'thread/unsubscribe' && r.params?.threadId === source
    )
  ).toHaveLength(1)
  peer.markOutdated?.()
  await peer.close()
})
