import { beforeEach, expect, it, vi } from 'vitest'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { uploadBotAvatar } from './bot-avatar-rpc'
import type * as BotHosts from './bot-hosts'

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(async (_bot: unknown, _method: string, _params: unknown) => ({ bot: { id: 'bot' } })),
  fit: vi.fn(async (png: string) => `fitted:${png}`),
  webClient: vi.fn(() => false)
}))
vi.mock('./bot-hosts', async (importOriginal) => ({
  ...(await importOriginal<typeof BotHosts>()),
  callBotRpc: mocks.rpc
}))
vi.mock('@/components/bots/bot-avatar-upload', () => ({ pairedHostAvatarPng: mocks.fit }))
vi.mock('@/app-shell/platform/web-client-location', () => ({
  isWebClientLocation: mocks.webClient
}))
vi.mock('./bot-catalog-snapshot', () => ({ stampBotHost: (_: unknown, bot: unknown) => bot }))
vi.mock('./bot-host-refresh', () => ({ refreshBotHost: async () => {} }))

beforeEach(() => vi.clearAllMocks())

async function sentPng(hostId: ExecutionHostId, webClient = false): Promise<unknown> {
  mocks.webClient.mockReturnValue(webClient)
  await uploadBotAvatar({ hostId, id: 'bot' }, 'png')
  return mocks.rpc.mock.lastCall?.[2]
}

it('sends the picture as is to the desktop own runtime', async () => {
  expect(await sentPng('local')).toMatchObject({ png: 'png' })
  expect(mocks.fit).not.toHaveBeenCalled()
})

it('fits the picture for every host reached over a paired connection', async () => {
  // Orca Web's 'local' host is the server it is paired with.
  expect(await sentPng('runtime:env')).toMatchObject({ png: 'fitted:png' })
  vi.clearAllMocks()
  expect(await sentPng('local', true)).toMatchObject({ png: 'fitted:png' })
})
