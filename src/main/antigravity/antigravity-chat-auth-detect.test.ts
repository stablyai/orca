import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import { agyCredentialPresence } from './agy-credential-presence'
import { detectAntigravityChatAuth } from './antigravity-chat-auth-detect'

vi.mock('./agy-credential-presence', () => ({ agyCredentialPresence: vi.fn() }))

const home = tmpdir()

beforeEach(() => vi.mocked(agyCredentialPresence).mockResolvedValue('locked'))

it('publishes an unknown sign-in state when the Google store cannot answer', async () => {
  const detection = await detectAntigravityChatAuth({
    config: () => ({ method: 'oauth-personal' }),
    launchEnv: async () => ({
      HOME: home,
      GOOGLE_APPLICATION_CREDENTIALS: join(home, 'orca-test-no-adc.json')
    }),
    apiKeyStatus: async () => ({ saved: false, inEnvironment: false }),
    liveChats: () => 0
  })

  expect(detection).toMatchObject({ agySignIn: { version: 1, state: 'unknown' } })
})
