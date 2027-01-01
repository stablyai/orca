import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { invite } from '../src/enrollment.js'
import { mailboxServer } from '../src/server.js'
import type { Store } from '../src/store.js'
import type { Limits, Publication } from '../src/types.js'

export async function start(s: Store, limits: Limits = { maxHops: 4, maxVisits: 2 }) {
  const app = mailboxServer(s, limits)
  app.server.listen(0, '127.0.0.1')
  await once(app.server, 'listening')
  const { port } = app.server.address() as AddressInfo
  const base = 'http://127.0.0.1:' + port + '/v1/'
  function request(path: string, token?: string, data?: unknown, signal?: AbortSignal) {
    return fetch(base + path, {
      method: data === undefined ? 'GET' : path === 'publications' ? 'PUT' : 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: 'Bearer ' + token } : {})
      },
      body: JSON.stringify(data),
      signal
    })
  }
  async function call<T>(path: string, token?: string, data?: unknown): Promise<T> {
    const response = await request(path, token, data)
    if (!response.ok)
      throw new Error('Mailbox returned ' + response.status + ' ' + (await response.text()))
    return (await response.json()) as T
  }
  async function join(
    name: string,
    allowFrom: Publication['allowFrom'] = 'space',
    permissions = ['publish', 'receive', 'send']
  ) {
    const code = invite(s, permissions)
    const device = await call<{ deviceId: string; token: string }>('enroll', undefined, {
      invite: code.invite,
      deviceName: name
    })
    const result = await call<{ publications: Publication[] }>('publications', device.token, {
      generation: 1,
      publications: [{ localBotKey: 'bot', displayName: 'Reviewer', allowFrom }]
    })
    return { ...device, pub: result.publications[0]!.publicationId }
  }
  return { ...app, request, call, join }
}
