import { expect, it, vi } from 'vitest'
import { makeTestBot } from '../../../bots/core/bot.test-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'
import { LOCAL_CLI_RPC_CALLER } from '../callers/rpc-caller-identity'
import { RpcDispatcher } from '../dispatcher'
import { BOT_METHODS } from '../methods/bots'

it('lets a local CLI rename a bot without granting owner-only edits', async () => {
  const runtime = new OrcaRuntimeService()
  const dispatcher = new RpcDispatcher({
    runtime,
    methods: BOT_METHODS.filter((method) => method.name === 'bots.update')
  })
  let saved = makeTestBot({ id: 'bot-1', chatSessionId: 'existing-chat' })
  vi.spyOn(runtime.parts.bots.records, 'update').mockImplementation(async (id, change) => {
    if (id !== saved.id) {
      throw new Error('Bot not found')
    }
    const updates = typeof change === 'function' ? change(saved) : change
    expect(updates).toEqual({ name: 'Release Scout' })
    if (typeof updates?.name !== 'string') {
      throw new Error('Expected a name-only rename')
    }
    saved = { ...saved, name: updates.name }
    return saved
  })
  const updateFromCli = (updates: { name: string; projectId?: string }) =>
    dispatcher.dispatch(
      { id: 'rename', authToken: '', method: 'bots.update', params: { botId: 'bot-1', updates } },
      { caller: LOCAL_CLI_RPC_CALLER }
    )

  expect(await updateFromCli({ name: 'Release Scout' })).toMatchObject({
    ok: true,
    result: { bot: { id: 'bot-1', name: 'Release Scout', chatSessionId: 'existing-chat' } }
  })
  expect(await updateFromCli({ name: 'Other Name', projectId: 'other-project' })).toMatchObject({
    ok: false,
    error: {
      code: 'invalid_argument',
      message: 'Only your owner changes your Who can ask or permissions, in Orca.'
    }
  })
  expect(saved.name).toBe('Release Scout')
})
