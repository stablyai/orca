import { expect, it, vi } from 'vitest'
import { CLI_AGENT_CALLER_CLIENT_CAPABILITY } from '#shared/remote-runtime/cli-agent-caller-capability'
import { applyBotUpdates } from '#shared/rpc-contract/bots-params'
import { OrcaRuntimeService } from '../../../../orca-runtime'
import { DESKTOP_RPC_CALLER, LOCAL_CLI_RPC_CALLER } from '../../../callers/rpc-caller-identity'
import { RpcDispatcher } from '../../../dispatcher'
import { BOT_METHODS } from '../../bots'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'

const paired = { clientKind: 'runtime', pairedDeviceId: 'device-1' } as const

const CALLERS = [
  ['the local CLI', { caller: LOCAL_CLI_RPC_CALLER }, false],
  [
    'the CLI over a pairing',
    { ...paired, clientCapabilities: [CLI_AGENT_CALLER_CLIENT_CAPABILITY] },
    false
  ],
  ['a desktop window', { caller: DESKTOP_RPC_CALLER }, true],
  ['a paired desktop', paired, true],
  ['a phone', { ...paired, clientKind: 'mobile' }, true]
] as const

it.each(CALLERS)('bots.delete from %s', async (_caller, transport, allowed) => {
  const runtime = new OrcaRuntimeService(null)
  vi.spyOn(runtime.parts.bots.records, 'list').mockReturnValue([])
  const remove = vi.spyOn(runtime.parts.bots.records, 'delete').mockResolvedValue({ deleted: true })
  const response = await new RpcDispatcher({ runtime, methods: BOT_METHODS }).dispatch(
    { id: 'r1', authToken: 't', method: 'bots.delete', params: { botId: 'bot-1' } },
    transport
  )
  expect(response.ok).toBe(allowed)
  expect(remove).toHaveBeenCalledTimes(allowed ? 1 : 0)
})

it.each(CALLERS)(
  'bots.update from %s renames, with owner-only fields kept to people',
  async (_caller, transport, person) => {
    const bot = makeTestBot({ id: 'bot-1', name: 'Scout' })
    const runtime = new OrcaRuntimeService(null)
    const update = vi.spyOn(runtime.bots, 'update').mockImplementation(async (_id, edit) => {
      const updates = typeof edit === 'function' ? edit(bot) : edit
      return updates ? applyBotUpdates(bot, updates) : bot
    })
    const dispatcher = new RpcDispatcher({ runtime, methods: BOT_METHODS })
    const send = (updates: object) =>
      dispatcher.dispatch(
        { id: 'r1', authToken: 't', method: 'bots.update', params: { botId: 'bot-1', updates } },
        transport
      )

    expect(await send({ name: 'Ranger' })).toMatchObject({
      ok: true,
      result: { bot: { id: 'bot-1', name: 'Ranger' } }
    })
    update.mockClear()
    const smuggled = await send({ name: 'Ranger', members: [] })
    expect(smuggled.ok).toBe(person)
    expect(update).toHaveBeenCalledTimes(person ? 1 : 0)
  }
)
