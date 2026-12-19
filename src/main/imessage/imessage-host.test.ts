import { dirname } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { ConnectorHostOptions } from '../connector-cloud/connector-host-install'
import { installIMessageHost } from './imessage-host'
import { disconnect } from './imessage-state'
import type { Command, Probe } from './imessage-transport'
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
  openMessages: async () => {},
  messagesAccounts: async () => ({
    automation: 'allowed',
    accounts: [{ id: 'example-account', address: 'self@example.test' }]
  })
}))

let commands: ReturnType<typeof workerCommands>
let profile: string
const retire = vi.fn(async () => {})
vi.mock('../worker-threads/worker-thread-request-queue', () => ({
  WorkerThreadRequestQueue: class {
    lock?: ReturnType<typeof lockLogin>
    dispatch(build: (id: number) => { command: Command | Probe }) {
      const { command } = build(1)
      if (command.kind === 'probe') {
        return { evidence: { file: 'test', high: 1, chatGuid: 'iMessage;-;self@example.test' } }
      }
      this.lock ??= lockLogin(profile)
      return commands(command)
    }
    dispose() {
      this.lock?.close()
    }
    retired = retire
  }
}))

it.each(['delete', 'disconnect'])(
  'clears a restored binding and releases the login on %s during startup',
  async (action) => {
    const { host, starting, ready, deleted } = await lifecycle()
    try {
      await starting.promise
      expect(() => lockLogin(profile)).toThrow('IMESSAGE_LOCKED')
      if (action === 'delete') {
        deleted()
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

async function lifecycle(restoring = true, active = false) {
  const { reader } = fixture()
  profile = dirname(reader.path)
  disconnect(reader.state, reader.connection, reader.target)
  commands = workerCommands(
    reader.state,
    reader.path,
    async () => {},
    () => start
  )
  const botId = 'scout'
  if (restoring) {
    await commands({ kind: 'open', setup: { ...reader.target, botId } })
  }
  const starting = Promise.withResolvers<void>()
  const ready = Promise.withResolvers<void>()
  let bots = [{ id: botId }]
  let written = () => {}
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The fixture supplies only the host dependencies used during opening and teardown.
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
      getExternalConversationSeam: () =>
        active ? { watch: () => () => {}, signal: new AbortController().signal } : null,
      notifyBotsChanged: () => {}
    }
  } as unknown as ConnectorHostOptions)
  const block = () =>
    reader.state.exec(
      "CREATE TRIGGER prevent_delete BEFORE DELETE ON connection BEGIN SELECT RAISE(ABORT,'blocked'); END"
    )
  return {
    host,
    starting,
    ready,
    block,
    deleted() {
      bots = []
      written()
    },
    reader,
    remove: () => host.setup({ action: 'disconnect', botId })
  }
}

it('rolls back a new binding when Connect cannot initialize', async () => {
  const { host, ready } = await lifecycle(false)
  try {
    await host.card()
    ready.resolve()
    await expect(
      host.setup({ action: 'connect', botId: 'scout', login: 'self@example.test' })
    ).rejects.toThrow('IMESSAGE_UNAVAILABLE')
    expect(await commands({ kind: 'open' })).toEqual({})
  } finally {
    host.stop()
  }
})

it('reports failed cleanup to Disconnect during startup', async () => {
  const { host, starting, block, remove } = await lifecycle()
  try {
    await starting.promise
    block()
    await expect(remove()).rejects.toThrow()
  } finally {
    host.stop()
  }
})

it('honors Disconnect before restored identity is known', async () => {
  const { host, ready, remove } = await lifecycle()
  try {
    const removing = remove()
    ready.resolve()
    await removing
    expect(await commands({ kind: 'open' })).toEqual({})
  } finally {
    host.stop()
  }
})

it('can retry Remove after storage recovers', async () => {
  const { host, reader, block, ready } = await lifecycle(true, true)
  try {
    ready.resolve()
    const card = await host.card()
    if (!card) {
      throw new Error('missing connection')
    }
    const remove = async () =>
      host.manage({
        action: 'manage',
        operation: 'remove',
        botId: 'scout',
        generation: (await host.card())!.generation
      })
    block()
    await expect(remove()).rejects.toThrow()
    reader.state.exec('DROP TRIGGER prevent_delete')
    await remove()
    expect(await host.card()).toBeNull()
  } finally {
    host.stop()
  }
})

it('allows Connect after worker retirement rejects', async () => {
  retire.mockRejectedValueOnce(new Error('termination failed'))
  const { host, ready } = await lifecycle(false, true)
  try {
    await host.card()
    ready.resolve()
    expect(
      await host.setup({ action: 'connect', botId: 'scout', login: 'self@example.test' })
    ).toEqual({ step: 'connected' })
    await host.setup({ action: 'disconnect', botId: 'scout' })
  } finally {
    host.stop()
  }
})

it('reports an unreadable saved connection to Disconnect', async () => {
  const { host, reader, remove } = await lifecycle()
  try {
    reader.state.exec('ALTER TABLE binding RENAME TO unreadable')
    await expect(remove()).rejects.toThrow()
    expect(reader.state.prepare('SELECT count(*) AS n FROM connection').get()?.n).toBe(1)
  } finally {
    host.stop()
  }
})

it('does not confirm a repeated Disconnect after cleanup failed', async () => {
  const { host, starting, block, remove } = await lifecycle()
  try {
    await starting.promise
    block()
    await expect(remove()).rejects.toThrow()
    await expect(remove()).rejects.toThrow()
  } finally {
    host.stop()
  }
})
