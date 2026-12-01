import { rm } from 'node:fs/promises'
import { afterEach, describe, expect, it } from 'vitest'
import { registerMiotsuHandlers } from './miotsu-ipc'
import { MiotsuConnectionService } from '../../miotsu/credentials/miotsu-connection-service'
import {
  fakeMiotsuServer,
  temporaryCredentialStore,
  TEST_MANIFEST_ORIGIN,
  testToken
} from '../../miotsu/credentials/miotsu-credential-test-fixture'
import type { IpcHandleListener } from '../lazy-ipc-handle-group'

const directories: string[] = []

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })))
})

describe('Miotsu IPC', () => {
  it('returns status metadata only and never the token', async () => {
    const { store, directory } = await temporaryCredentialStore()
    directories.push(directory)
    const server = fakeMiotsuServer({})
    const service = new MiotsuConnectionService({
      store,
      discoveryTransport: server.transport,
      apiTransport: server.transport
    })
    const handlers = new Map<string, IpcHandleListener>()
    registerMiotsuHandlers(
      { handle: (channel, listener) => handlers.set(channel, listener) },
      service
    )
    const token = testToken()

    const connected = await invoke(handlers, 'miotsu:connect', {
      baseUrl: TEST_MANIFEST_ORIGIN,
      token,
      account: 'work'
    })
    const status = await invoke(handlers, 'miotsu:status')
    const verified = await invoke(handlers, 'miotsu:verify')

    expect(JSON.stringify(connected)).not.toContain(token)
    expect(JSON.stringify(status)).not.toContain(token)
    expect(JSON.stringify(verified)).not.toContain(token)
    expect(connected).toMatchObject({ ok: true })
    expect(status).toMatchObject({ ok: true, credentialProtection: { kind: 'os-keychain' } })
    expect(verified).toMatchObject({ ok: true })
  })

  it('rejects a connect payload without a token', async () => {
    const { store, directory } = await temporaryCredentialStore()
    directories.push(directory)
    const service = new MiotsuConnectionService({ store })
    const handlers = new Map<string, IpcHandleListener>()
    registerMiotsuHandlers(
      { handle: (channel, listener) => handlers.set(channel, listener) },
      service
    )

    expect(
      await invoke(handlers, 'miotsu:connect', { baseUrl: TEST_MANIFEST_ORIGIN })
    ).toMatchObject({ ok: false, error: { code: 'invalid_request' } })
  })
})

async function invoke(
  handlers: Map<string, IpcHandleListener>,
  channel: string,
  args?: unknown
): Promise<unknown> {
  const handler = handlers.get(channel)
  if (!handler) {
    throw new Error(`missing handler ${channel}`)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the Miotsu handlers ignore the Electron event, so a placeholder is enough.
  return handler({} as never, args)
}
