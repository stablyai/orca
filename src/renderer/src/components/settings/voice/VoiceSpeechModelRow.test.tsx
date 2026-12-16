// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setRendererUiLanguage } from '@/i18n/i18n'
import { TranslationScopeProvider } from '@/i18n/translation-scope-provider'
import type { SpeechModelManifest } from '../../../../../shared/speech/speech-types'
import { VoiceSpeechModelRow } from './VoiceSpeechModelRow'

const openAiCompatibleModel: SpeechModelManifest = {
  id: 'openai-compatible',
  label: 'OpenAI-compatible',
  type: 'openai',
  provider: 'openai-compatible',
  language: 'multilingual',
  languages: ['en', 'zh'],
  dictationLanguages: ['en', 'zh'],
  sampleRate: 16000,
  streaming: false
}

const openAiModel: SpeechModelManifest = {
  id: 'openai-gpt-transcribe',
  label: 'GPT Transcribe',
  type: 'openai',
  provider: 'openai',
  language: 'multilingual',
  languages: ['en', 'zh'],
  dictationLanguages: ['en', 'zh'],
  sampleRate: 16000,
  streaming: false
}

const noopActions = {
  onUse: vi.fn(),
  onDownload: vi.fn(),
  onCancelDownload: vi.fn(),
  onDelete: vi.fn(),
  onSetUpCloud: vi.fn(),
  onSetUp: vi.fn(),
  onChooseFile: vi.fn()
}

describe('VoiceSpeechModelRow localization', () => {
  beforeEach(async () => {
    await setRendererUiLanguage('en')
  })

  afterEach(async () => {
    cleanup()
    await setRendererUiLanguage('en')
  })

  it('localizes the openai-compatible model label in zh-Hant while preserving other model labels', async () => {
    render(
      <TranslationScopeProvider>
        <VoiceSpeechModelRow
          row={{
            manifest: openAiCompatibleModel,
            state: { id: openAiCompatibleModel.id, status: 'not-downloaded' },
            quality: { kind: 'unmeasured' }
          }}
          active={false}
          recommended={false}
          setUpPending={false}
          deletePending={false}
          modelFile={undefined}
          chooseFilePending={false}
          {...noopActions}
        />
        <VoiceSpeechModelRow
          row={{
            manifest: openAiModel,
            state: { id: openAiModel.id, status: 'ready' },
            quality: { kind: 'unmeasured' }
          }}
          active={false}
          recommended={false}
          setUpPending={false}
          deletePending={false}
          modelFile={undefined}
          chooseFilePending={false}
          {...noopActions}
        />
      </TranslationScopeProvider>
    )

    expect(screen.getByText('OpenAI-compatible')).toBeTruthy()
    expect(screen.getByText('GPT Transcribe')).toBeTruthy()

    await act(async () => {
      await setRendererUiLanguage('zh-Hant')
    })

    expect(screen.getByText('OpenAI 相容')).toBeTruthy()
    expect(screen.queryByText('OpenAI-compatible')).toBeNull()
    expect(screen.getByText('GPT Transcribe')).toBeTruthy()
  })
})
