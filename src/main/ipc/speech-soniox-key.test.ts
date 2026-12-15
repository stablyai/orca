import { describe, expect, it, vi } from 'vitest'

const { handlers } = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => {
      handlers.set(channel, handler)
    }
  }
}))
vi.mock('../speech/soniox-api-key-store', () => ({
  hasSonioxSpeechApiKey: async () => true,
  getSonioxSpeechApiKeyProtection: async () => 'plaintext',
  clearSonioxSpeechApiKey: async () => undefined,
  readSonioxSpeechRegion: async () => 'eu'
}))
const { saveVerified } = vi.hoisted(() => ({ saveVerified: vi.fn(async () => undefined) }))
vi.mock('../speech/soniox-key-verification', () => ({
  saveVerifiedSonioxSpeechApiKey: saveVerified
}))

import { registerSonioxSpeechKeyHandlers } from './speech-soniox-key'

describe('Soniox key IPC', () => {
  it('answers status and save with plain values Electron can clone', async () => {
    registerSonioxSpeechKeyHandlers()
    // A Promise in the reply fails structured clone, which hid the unsealed-key notice.
    await expect(handlers.get('speech:getSonioxApiKeyStatus')!({})).resolves.toEqual({
      configured: true,
      protection: 'plaintext',
      region: 'eu'
    })
    await expect(handlers.get('speech:saveSonioxApiKey')!({}, 'key', 'eu')).resolves.toEqual({
      configured: true,
      protection: 'plaintext',
      region: 'eu'
    })
    expect(saveVerified).toHaveBeenCalledWith('key', 'eu')
  })

  it('refuses a region that is not a Soniox host, before the key goes anywhere', async () => {
    saveVerified.mockClear()
    registerSonioxSpeechKeyHandlers()
    await expect(
      handlers.get('speech:saveSonioxApiKey')!({}, 'key', 'attacker.example.com')
    ).rejects.toThrow('Unknown Soniox region')
    expect(saveVerified).not.toHaveBeenCalled()
  })
})
