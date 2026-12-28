import { expect, it, vi } from 'vitest'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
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
  ['a paired desktop', paired, true],
  ['a phone', { ...paired, clientKind: 'mobile' }, true]
] as const)('bots.delete from %s', async (_caller, transport, allowed) => {
  const runtime = new OrcaRuntimeService(null)
  vi.spyOn(runtime.bots, 'list').mockReturnValue([])
  const remove = vi.spyOn(runtime.bots, 'delete').mockResolvedValue({ deleted: true })
  const response = await new RpcDispatcher({ runtime, methods: BOT_METHODS }).dispatch(
    { id: 'r1', authToken: 't', method: 'bots.delete', params: { botId: 'bot-1' } },
    transport
  )
  expect(response.ok).toBe(allowed)
  expect(remove).toHaveBeenCalledTimes(allowed ? 1 : 0)
})

// Else its login stays behind, and no later start can tell it from another profile's.
it('deletes no bot whose chat app logins cannot be deleted', async () => {
  const runtime = new OrcaRuntimeService(null)
  vi.spyOn(runtime.bots, 'list').mockReturnValue([makeTestBot({ id: 'bot-1' })])
  const remove = vi.spyOn(runtime.bots, 'delete').mockResolvedValue({ deleted: true })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the draft check reads only the workspaces.
  vi.spyOn(runtime, 'requireStore').mockReturnValue({ getFolderWorkspaces: () => [] } as never)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deleting a bot calls only this member.
  runtime.parts.bots.chatAppHostLifecycle = {
    forgetBot: () => Promise.reject(new Error('disk is full'))
  } as never
  const response = await new RpcDispatcher({ runtime, methods: BOT_METHODS }).dispatch(
    { id: 'r1', authToken: 't', method: 'bots.delete', params: { botId: 'bot-1' } },
    { caller: DESKTOP_RPC_CALLER }
  )
  expect(response).toMatchObject({ ok: false, error: { message: 'disk is full' } })
  expect(remove).not.toHaveBeenCalled()
})
