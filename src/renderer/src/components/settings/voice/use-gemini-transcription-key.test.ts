// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { useGeminiTranscriptionKey } from './use-gemini-transcription-key'

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (_key: string, fallback: string) => fallback
}))

let finishSave = (): void => {}
let selectedId = 'model-a'
const updateVoiceSettings = vi.fn((updates: { sttModel?: string }) => {
  selectedId = updates.sttModel ?? selectedId
})

beforeEach(() => {
  selectedId = 'model-a'
  updateVoiceSettings.mockClear()
  vi.stubGlobal('api', {
    speech: {
      getGeminiApiKeyStatus: async () => ({ configured: false, protection: null }),
      saveGeminiApiKey: () =>
        new Promise<void>((resolve) => {
          finishSave = resolve
        })
    }
  })
})

function renderKey() {
  return renderHook(() =>
    useGeminiTranscriptionKey({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only id and provider
      readSelectedModel: () => ({ id: selectedId, provider: 'local' }) as never,
      updateVoiceSettings,
      refreshModelStates: () => {}
    })
  )
}

it('selects Gemini once the key saves when the user made no other choice', async () => {
  const key = renderKey()
  act(() => key.result.current.open('gemini'))
  const saving = key.result.current.save()
  await act(async () => {
    finishSave()
    await saving
  })
  expect(selectedId).toBe('gemini')
})

it('keeps the user choice when they pick A -> B -> A while the save is pending', async () => {
  const key = renderKey()
  act(() => key.result.current.open('gemini'))
  const saving = key.result.current.save()
  for (const id of ['model-b', 'model-a']) {
    key.result.current.cancelSelection()
    updateVoiceSettings({ sttModel: id })
  }
  await act(async () => {
    finishSave()
    await saving
  })
  expect(selectedId).toBe('model-a')
  expect(updateVoiceSettings).toHaveBeenCalledTimes(2)
})

it('leaves a dialog reopened during a pending save open with its own selection', async () => {
  const key = renderKey()
  act(() => key.result.current.open('gemini'))
  const saving = key.result.current.save()
  act(() => key.result.current.setDialogOpen(false))
  act(() => key.result.current.open('gemini-next'))
  await act(async () => {
    finishSave()
    await saving
  })
  expect(key.result.current.dialogOpen).toBe(true)
  expect(updateVoiceSettings).not.toHaveBeenCalled()
  const savingNext = key.result.current.save()
  await act(async () => {
    finishSave()
    await savingNext
  })
  expect(selectedId).toBe('gemini-next')
})
