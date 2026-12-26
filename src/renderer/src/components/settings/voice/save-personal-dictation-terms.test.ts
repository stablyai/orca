import { expect, it, vi } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { DictationTerm } from '#shared/speech/dictation/dictation-dictionary'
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
  const addExpo = (current: readonly DictationTerm[]) => [...current, { term: 'Expo' }]
  expect(await savePersonalDictationTerms(addExpo)).toBe(false)
  expect(useAppStore.getState().settings?.voice?.dictationTerms).toEqual([{ term: 'Orca' }])

  expect(await savePersonalDictationTerms(addExpo)).toBe(true)
  expect(useAppStore.getState().settings?.voice).toMatchObject({
    removeFillerWords: true,
    dictationTerms: [{ term: 'Orca' }, { term: 'Expo' }]
  })
})

it('keeps a word whose save is still running when a list is imported', async () => {
  const settings = getDefaultSettings('/Users/test')
  let stored: GlobalSettings = {
    ...settings,
    voice: { ...settings.voice!, dictationTerms: [{ term: 'Orca' }] }
  }
  let finishFirst = (): void => {}
  const firstWrite = new Promise<void>((resolve) => {
    finishFirst = resolve
  })
  const write = vi.fn(async (updates: Partial<GlobalSettings>) => {
    await firstWrite
    stored = { ...stored, ...updates }
    return stored
  })
  vi.stubGlobal('window', { api: { settings: { set: write } } })
  useAppStore.setState({ settings: stored })

  const add = savePersonalDictationTerms((current) => [...current, { term: 'Expo' }])
  const imported = savePersonalDictationTerms((current) => [...current, { term: 'Terraform' }])
  finishFirst()

  expect(await Promise.all([add, imported])).toEqual([true, true])
  expect(stored.voice?.dictationTerms).toEqual([
    { term: 'Orca' },
    { term: 'Expo' },
    { term: 'Terraform' }
  ])
})

it('refuses an import that an earlier running save left no room for', async () => {
  const settings = getDefaultSettings('/Users/test')
  const nearlyFull = Array.from({ length: 499 }, (_, index) => ({ term: `stored${index}` }))
  let stored: GlobalSettings = {
    ...settings,
    voice: { ...settings.voice!, dictationTerms: nearlyFull }
  }
  const write = async (updates: Partial<GlobalSettings>) => {
    stored = { ...stored, ...updates }
    return stored
  }
  vi.stubGlobal('window', { api: { settings: { set: write } } })
  useAppStore.setState({ settings: stored })

  const add = savePersonalDictationTerms((current) => [...current, { term: 'Expo' }])
  const imported = savePersonalDictationTerms((current) => [...current, { term: 'Terraform' }])

  expect(await Promise.all([add, imported])).toEqual([true, false])
  expect(stored.voice?.dictationTerms).toEqual([...nearlyFull, { term: 'Expo' }])
})
