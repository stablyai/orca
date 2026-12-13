import { dirname } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { ConnectorHostOptions } from '../connector-cloud/connector-host-install'
import { installIMessageHost } from './imessage-host'
import { disconnect } from './imessage-state'
import type { Command } from './imessage-transport'
import { lockLogin, workerCommands } from './imessage-worker'
import { fixture, start } from './self-chat.test-fixture'

vi.mock('../external-conversations/external-conversation-runtime-host', () => ({
  runtimeConversationHost: () => ({})
}))
vi.mock('./imessage-switch', () => ({
  requireIMessageHost: () => {},
  imessageConnectorOn: () => true
}))
vi.mock('./imessage-permissions', () => ({
  messagesAccounts: async () => ({ automation: 'closed', accounts: [] })
}))

let commands: ReturnType<typeof workerCommands>
let profile: string
vi.mock('../worker-threads/worker-thread-request-queue', () => ({
  WorkerThreadRequestQueue: class {
    lock?: ReturnType<typeof lockLogin>
    dispatch(build: (id: number) => { command: Command }) {
      this.lock ??= lockLogin(profile)
      return commands(build(1).command)
    }
    dispose() {
      this.lock?.close()
    }
    async retired() {}
  }
}))

it.each(['delete', 'disconnect'])(
  'clears a restored binding and releases the login on %s during startup',
  async (action) => {
    const { reader } = fixture()
    profile = dirname(reader.path)
    disconnect(reader.state, reader.connection, reader.target)
    commands = workerCommands(
      reader.state,
      reader.path,
      async () => {},
      () => start
    )
    await commands({ kind: 'open', setup: { ...reader.target, botId: 'scout' } })
    const starting = Promise.withResolvers<void>()
    const ready = Promise.withResolvers<void>()
    let bots = [{ id: 'scout' }]
    let written = () => {}
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Startup stops before polling and only uses the supplied runtime and store methods.
    const host = installIMessageHost({
      kind: 'desktop',
      userDataPath: profile,
      isFenced: () => false,
      store: { getBots: () => bots, getSettings: () => ({}) },
      runtime: {
        onBotsWritten(listener: () => void) {
          written = listener
          return () => {}
        },
        ensureStructuredAgentSessionHost() {
          starting.resolve()
          return ready.promise
        },
        getExternalConversationSeam: () => ({}),
        notifyBotsChanged: () => {}
      }
    } as ConnectorHostOptions)
    try {
      await starting.promise
      expect(() => lockLogin(profile)).toThrow('IMESSAGE_LOCKED')
      if (action === 'delete') {
        bots = []
        written()
        ready.resolve()
      } else {
        await host.setup({ action: 'disconnect', botId: 'scout' })
      }
      expect(await host.card()).toBeNull()
      expect(await commands({ kind: 'open' })).toEqual({})
      lockLogin(profile).close()
    } finally {
      ready.resolve()
      host.stop()
    }
  }
)
