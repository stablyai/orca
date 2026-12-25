import { expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { useAppStore } from '@/store/index'
import { savePersonalDictationTerms } from './save-personal-dictation-terms'

// The import dialog drops the pasted list once this says it was saved.
it('reports a failed settings write, and keeps the other voice settings on a good one', async () => {
  const settings = getDefaultSettings('/Users/test')
  const voice = { ...settings.voice!, removeFillerWords: true, dictationTerms: [{ term: 'Orca' }] }
  const write = vi.fn(async (updates: Partial<GlobalSettings>) => ({ ...settings, ...updates }))
  vi.stubGlobal('window', { api: { settings: { set: write } } })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  useAppStore.setState({ settings: { ...settings, voice } })

  write.mockRejectedValueOnce(new Error('disk full'))
  expect(await savePersonalDictationTerms([{ term: 'Orca' }, { term: 'Expo' }])).toBe(false)
  expect(useAppStore.getState().settings?.voice?.dictationTerms).toEqual([{ term: 'Orca' }])

  expect(await savePersonalDictationTerms([{ term: 'Orca' }, { term: 'Expo' }])).toBe(true)
  expect(useAppStore.getState().settings?.voice).toMatchObject({
    removeFillerWords: true,
    dictationTerms: [{ term: 'Orca' }, { term: 'Expo' }]
  })
})
