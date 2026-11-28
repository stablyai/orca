import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import { agyCredentialPresence } from './agy-credential-presence'
import { detectAntigravityChatAuth } from './antigravity-chat-auth-detect'

vi.mock('./agy-credential-presence', () => ({ agyCredentialPresence: vi.fn() }))

const home = tmpdir()

beforeEach(() => vi.mocked(agyCredentialPresence).mockResolvedValue('locked'))

const detect = () =>
  detectAntigravityChatAuth({
    config: () => ({ method: 'oauth-personal' }),
    launchEnv: async () => ({
      HOME: home,
      GOOGLE_APPLICATION_CREDENTIALS: join(home, 'orca-test-no-adc.json')
    }),
    apiKeyStatus: async () => ({ saved: false, inEnvironment: false }),
    liveChats: () => 0
  })

it('publishes an unknown sign-in state when the Google store cannot answer', async () => {
  const detection = await detect()
  expect(detection).toMatchObject({ agySignIn: { version: 1, state: 'unknown' } })
  // Older clients read this flag as a checked answer; it is no longer sent.
  expect(detection).not.toHaveProperty('agySignedOut')
})

// Absence stays internal ("Ship the smaller fix"): the payload never says signed out.
it('publishes an unknown sign-in state when the Google store is definitely absent', async () => {
  vi.mocked(agyCredentialPresence).mockResolvedValue('absent')
  const detection = await detect()
  expect(detection).toMatchObject({
    googleSignIn: { personal: false },
    agySignIn: { version: 1, state: 'unknown' }
  })
  expect(detection).not.toHaveProperty('agySignedOut')
})

it('reads the store with the environment chats launch with', async () => {
  await detect()
  expect(agyCredentialPresence).toHaveBeenCalledWith(
    home,
    expect.objectContaining({ GOOGLE_APPLICATION_CREDENTIALS: join(home, 'orca-test-no-adc.json') })
  )
})
