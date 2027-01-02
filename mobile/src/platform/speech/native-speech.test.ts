import { expect, it } from 'vitest'
import { speechStatusResultSchema } from '../../mobile-web-shell/bridge/native-capabilities/bridge-speech-verbs'
import { mountFixture } from '../../test-support/mount-fixture'
import { createNativeSpeechServer, type NativeSpeechEngine } from './native-speech'

it('returns the Computer route even when phone recognition never answers', async () => {
  const server = createNativeSpeechServer(
    mountFixture<NativeSpeechEngine>({
      readPreference: async () => 'computer' as const,
      availability: () => new Promise<never>(() => {}),
      onText: () => {},
      onError: () => {}
    })
  )

  const reply = await server.serve({ action: 'status', locale: 'en-US' })
  expect(speechStatusResultSchema.parse(reply).preference).toBe('computer')
})
