import { expect, it, vi } from 'vitest'
import { CLI_AGENT_CALLER_CLIENT_CAPABILITY } from '#shared/remote-runtime/cli-agent-caller-capability'
import { OrcaRuntimeService } from '../../../../orca-runtime'
import { DESKTOP_RPC_CALLER, LOCAL_CLI_RPC_CALLER } from '../../../callers/rpc-caller-identity'
import { RpcDispatcher } from '../../../dispatcher'
import { BOT_METHODS } from '../../bots'

const paired = { clientKind: 'runtime', pairedDeviceId: 'device-1' } as const

it.each([
  ['the local CLI', { caller: LOCAL_CLI_RPC_CALLER }, false],
  [
    'the CLI over a pairing',
    { ...paired, clientCapabilities: [CLI_AGENT_CALLER_CLIENT_CAPABILITY] },
    false
  ],
  ['a desktop window', { caller: DESKTOP_RPC_CALLER }, true],
  ['a paired desktop', paired, false],
  ['a phone', { ...paired, clientKind: 'mobile' }, true]
] as const)('bots.delete from %s', async (_caller, transport, allowed) => {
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

it('tells a paired desktop to delete the bot on the computer that runs it', async () => {
  const runtime = new OrcaRuntimeService(null)
  vi.spyOn(runtime.parts.bots.records, 'list').mockReturnValue([])
  const remove = vi.spyOn(runtime.parts.bots.records, 'delete').mockResolvedValue({ deleted: true })
  const response = await new RpcDispatcher({ runtime, methods: BOT_METHODS }).dispatch(
    { id: 'r1', authToken: 't', method: 'bots.delete', params: { botId: 'bot-1' } },
    paired
  )
  expect(response.ok).toBe(false)
  expect(response.ok ? '' : response.error.message).toContain(
    'Bots can only be deleted on the computer that runs them.'
  )
  expect(remove).not.toHaveBeenCalled()
})
