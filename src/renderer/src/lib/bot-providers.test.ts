import { beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import {
  createBotProvider,
  deleteBotProvider,
  deleteBotProviderCredential,
  listBotProviders,
  setBotProviderCredential,
  testBotProvider,
  updateBotProvider
} from './bot-providers'

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(async (_bot: unknown, _method: string, _params: unknown) => ({
    providers: [],
    provider: { id: 'prov-1' },
    deleted: true,
    ok: true
  }))
}))

vi.mock('./bot-hosts', () => ({
  callBotRpc: mocks.rpc
}))

describe('bot-providers renderer RPC host ID consistency (R3)', () => {
  beforeEach(() => vi.clearAllMocks())

  it('uses target-local executionHostId when calling provider RPCs on a paired server so launch reads the saved key', async () => {
    const pairedBot = { hostId: 'runtime:env-paired-1' as const }

    await listBotProviders(pairedBot)
    expect(mocks.rpc).toHaveBeenLastCalledWith(pairedBot, 'bots.providers.list', {
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })

    await createBotProvider(pairedBot, {
      displayName: 'Paired Server Provider',
      adapter: 'claude',
      protocol: 'anthropic-messages',
      apiKey: 'sk-ant-mock-paired-r3'
    })
    expect(mocks.rpc).toHaveBeenLastCalledWith(
      pairedBot,
      'bots.providers.create',
      expect.objectContaining({ executionHostId: LOCAL_EXECUTION_HOST_ID })
    )

    await updateBotProvider(pairedBot, { providerId: 'prov-1', displayName: 'Renamed' })
    expect(mocks.rpc).toHaveBeenLastCalledWith(
      pairedBot,
      'bots.providers.update',
      expect.objectContaining({ executionHostId: LOCAL_EXECUTION_HOST_ID })
    )

    await setBotProviderCredential(pairedBot, 'prov-1', 'sk-ant-mock-paired-r3-2')
    expect(mocks.rpc).toHaveBeenLastCalledWith(
      pairedBot,
      'bots.providers.setCredential',
      expect.objectContaining({ executionHostId: LOCAL_EXECUTION_HOST_ID })
    )

    await testBotProvider(pairedBot, { providerId: 'prov-1' })
    expect(mocks.rpc).toHaveBeenLastCalledWith(
      pairedBot,
      'bots.providers.testConnection',
      expect.objectContaining({ executionHostId: LOCAL_EXECUTION_HOST_ID })
    )

    await deleteBotProviderCredential(pairedBot, 'prov-1')
    expect(mocks.rpc).toHaveBeenLastCalledWith(
      pairedBot,
      'bots.providers.deleteCredential',
      expect.objectContaining({ executionHostId: LOCAL_EXECUTION_HOST_ID })
    )

    await deleteBotProvider(pairedBot, 'prov-1')
    expect(mocks.rpc).toHaveBeenLastCalledWith(
      pairedBot,
      'bots.providers.delete',
      expect.objectContaining({ executionHostId: LOCAL_EXECUTION_HOST_ID })
    )
  })
})
