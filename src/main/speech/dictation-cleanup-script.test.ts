import { describe, expect, it } from 'vitest'
import { getDefaultVoiceSettings } from '../../shared/orca-profiles/constants'
import { inDictatedScript } from './dictation-cleanup-service'

describe('cleaned dictation in Traditional Chinese', () => {
  it("applies the user's dictionary after converting the agent's answer", async () => {
    const deps = {
      getSettings: () => ({
        voice: {
          ...getDefaultVoiceSettings(),
          sttModel: 'whisper-tiny',
          dictationLanguage: 'zh-Hant'
        }
      }),
      getAgentEnvResolvers: () => undefined
    }
    const terms = [{ term: '文件', heardAs: '檔案' }]
    await expect(inDictatedScript('请看合约文件', terms, deps)).resolves.toBe('請看合約文件')
  })
})
