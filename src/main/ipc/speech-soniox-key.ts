import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'
import {
  clearSonioxSpeechApiKey,
  getSonioxSpeechApiKeyProtection,
  hasSonioxSpeechApiKey,
  readSonioxSpeechRegion
} from '../speech/soniox-api-key-store'
import { saveVerifiedSonioxSpeechApiKey } from '../speech/soniox-key-verification'
import { isSonioxRegion } from '../../shared/speech/soniox-region'

export function registerSonioxSpeechKeyHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  ipc.handle('speech:getSonioxApiKeyStatus', async () => ({
    configured: await hasSonioxSpeechApiKey(),
    protection: await getSonioxSpeechApiKeyProtection(),
    region: await readSonioxSpeechRegion()
  }))

  ipc.handle('speech:saveSonioxApiKey', async (_event, apiKey: string, region: unknown) => {
    // The region picks the host the key is sent to, so only the known Soniox hosts are allowed.
    if (!isSonioxRegion(region)) {
      throw new Error('Unknown Soniox region')
    }
    await saveVerifiedSonioxSpeechApiKey(apiKey, region)
    return { configured: true, protection: await getSonioxSpeechApiKeyProtection(), region }
  })

  ipc.handle('speech:clearSonioxApiKey', async () => {
    await clearSonioxSpeechApiKey()
    return { configured: false, protection: null, region: null }
  })
}
