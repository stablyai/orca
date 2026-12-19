import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDefaultVoiceSettings } from '../../shared/orca-profiles/constants'
import { DICTATION_CLEANUP_TIMEOUT_MS } from '../../shared/speech/dictation/dictation-cleanup'
import type * as TraditionalChinese from '../../shared/speech/dictation/dictation-traditional-chinese'
import { cleanUpDictatedText, type DictationCleanupDeps } from './dictation-cleanup-service'

const converterLoad: { mode: 'real' | 'fail' | 'hang' } = vi.hoisted(() => ({ mode: 'real' }))

vi.mock('../../shared/speech/dictation/dictation-cleanup', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isDictationCleanupOn: () => true
}))
vi.mock('../text-generation/commit-message-text-generation', () => ({
  resolveCommitMessageSettings: () => ({ ok: true, params: { agentId: 'custom', model: 'm' } })
}))
vi.mock('../text-generation/execution/commit-message-agent-environment', () => ({
  prepareLocalCommitMessageAgentEnv: async () => ({ ok: true })
}))
vi.mock('../text-generation/requests/dictation-cleanup-generation-request', () => ({
  generateDictationCleanup: async () => ({ success: true, text: '请看合约文件' })
}))
vi.mock('../../shared/speech/dictation/dictation-traditional-chinese', async (importOriginal) => {
  const actual = await importOriginal<typeof TraditionalChinese>()
  return {
    ...actual,
    loadTraditionalChineseConverter: () =>
      converterLoad.mode === 'fail'
        ? Promise.reject(new Error('tables missing'))
        : converterLoad.mode === 'hang'
          ? new Promise(() => {})
          : actual.loadTraditionalChineseConverter()
  }
})

const voice = (dictationLanguage: string) => ({
  ...getDefaultVoiceSettings(),
  sttModel: 'whisper-tiny',
  dictationLanguage
})
const terms = [{ term: '文件', heardAs: '檔案' }]

function cleanUp(getSettings: DictationCleanupDeps['getSettings'], modelId?: string) {
  return cleanUpDictatedText(
    { text: '请看合约文件', terms, ...(modelId ? { modelId } : {}) },
    { getSettings, getAgentEnvResolvers: () => undefined }
  )
}

describe('AI cleanup with Traditional Chinese output', () => {
  afterEach(() => {
    converterLoad.mode = 'real'
    vi.useRealTimers()
  })

  it('converts and respells with the settings the request started with', async () => {
    const getSettings = vi
      .fn()
      .mockReturnValueOnce({ voice: voice('zh-Hant') })
      .mockReturnValue({ voice: voice('zh') })
    await expect(cleanUp(getSettings)).resolves.toMatchObject({
      status: 'cleaned',
      text: '請看合約文件'
    })
  })

  it('keeps the cleaned text when the tables fail to load', async () => {
    converterLoad.mode = 'fail'
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await expect(cleanUp(() => ({ voice: voice('zh-Hant') }))).resolves.toMatchObject({
      status: 'cleaned',
      text: '请看合约文件'
    })
  })

  it('times out while the tables are still loading', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    converterLoad.mode = 'hang'
    const result = cleanUp(() => ({ voice: voice('zh-Hant') }))
    await vi.advanceTimersByTimeAsync(DICTATION_CLEANUP_TIMEOUT_MS)
    await expect(result).resolves.toEqual({ status: 'timed-out' })
  })

  it('writes for the model the phone dictated with, not the stored one', async () => {
    const stored = { ...voice('zh-Hant'), sttModel: 'parakeet-unified-en-0.6b' }
    await expect(cleanUp(() => ({ voice: stored }), 'whisper-tiny')).resolves.toMatchObject({
      status: 'cleaned',
      text: '請看合約文件'
    })
  })
})
