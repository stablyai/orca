// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { UiLanguage } from '../../../../shared/i18n/ui-language'
import { useAppStore } from '@/store'
import type * as RendererI18n from '@/i18n/i18n'
import { loadRendererUiLanguage, RendererLanguageLoadError } from '@/i18n/i18n'
import { useLanguageReadiness } from '@/i18n/language-readiness'
import { selectUiLanguage } from './language-selection'
import { useUiLanguageSelection } from './use-ui-language-selection'

vi.mock('@/i18n/i18n', async (importOriginal) => {
  const actual = await importOriginal<typeof RendererI18n>()
  return {
    ...actual,
    loadRendererUiLanguage: vi.fn(),
    translate: vi.fn((_key: string, fallback: string) => fallback)
  }
})

type Deferred<T> = {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
}

function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function seedSettings(
  uiLanguage: UiLanguage,
  onSave?: (updates: Partial<GlobalSettings>) => Promise<void> | void
): void {
  useAppStore.setState({
    settings: { ...getDefaultSettings('/tmp'), uiLanguage },
    updateSettingsOrThrow: async (updates) => {
      await onSave?.(updates)
      useAppStore.setState((state) => ({
        settings: state.settings ? { ...state.settings, ...updates } : null
      }))
    }
  })
}

function setWebClientEnvironment(enabled: boolean, readLanguage?: () => UiLanguage): void {
  if (enabled && readLanguage) {
    Reflect.set(window, '__ORCA_WEB_CLIENT__', true)
    Reflect.set(window, 'api', {
      settings: {
        getSync: () => ({ ...getDefaultSettings('/tmp'), uiLanguage: readLanguage() })
      }
    })
  } else {
    Reflect.deleteProperty(window, '__ORCA_WEB_CLIENT__')
    Reflect.deleteProperty(window, 'api')
  }
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  setWebClientEnvironment(false)
  useAppStore.setState(useAppStore.getInitialState(), true)
  useLanguageReadiness.setState(useLanguageReadiness.getInitialState(), true)
  vi.clearAllMocks()
})

describe('selectUiLanguage slow catalog recovery', () => {
  it('applies and saves a selection when the catalog finishes within the grace window after initial timeout', async () => {
    vi.useFakeTimers()
    seedSettings('system')
    const completion = deferred<string>()
    vi.mocked(loadRendererUiLanguage).mockRejectedValueOnce(
      new RendererLanguageLoadError(completion.promise)
    )

    const selection = selectUiLanguage('zh')
    await vi.advanceTimersByTimeAsync(1_100)
    completion.resolve('zh')

    await expect(selection).resolves.toBe(true)
    expect(useAppStore.getState().settings?.uiLanguage).toBe('zh')
  })

  it('unlocks after the grace window and still saves when a very slow catalog eventually succeeds', async () => {
    vi.useFakeTimers()
    seedSettings('system')
    const completion = deferred<string>()
    vi.mocked(loadRendererUiLanguage).mockRejectedValueOnce(
      new RendererLanguageLoadError(completion.promise)
    )

    const selection = selectUiLanguage('zh')
    const caught = selection.then(
      () => null,
      (error: unknown) => error
    )
    await vi.advanceTimersByTimeAsync(5_000)

    expect(await caught).toBeInstanceOf(RendererLanguageLoadError)
    expect(useAppStore.getState().settings?.uiLanguage).toBe('system')

    completion.resolve('zh')
    await vi.advanceTimersByTimeAsync(0)
    expect(useAppStore.getState().settings?.uiLanguage).toBe('zh')
  })

  it('rejects immediately without waiting for the grace window when the catalog request fails', async () => {
    vi.useFakeTimers()
    seedSettings('system')
    const failed = Promise.reject(new Error('Language catalog request failed: 503'))
    failed.catch(() => undefined)
    vi.mocked(loadRendererUiLanguage).mockRejectedValueOnce(new RendererLanguageLoadError(failed))

    await expect(selectUiLanguage('zh')).rejects.toBeInstanceOf(RendererLanguageLoadError)
    expect(useAppStore.getState().settings?.uiLanguage).toBe('system')
  })

  it('skips a late write in the web client when another tab saved a different language', async () => {
    vi.useFakeTimers()
    let sharedBrowserLanguage: UiLanguage = 'system'
    setWebClientEnvironment(true, () => sharedBrowserLanguage)
    seedSettings('system', (updates) => {
      if (updates.uiLanguage) {
        sharedBrowserLanguage = updates.uiLanguage
      }
    })

    const completion = deferred<string>()
    vi.mocked(loadRendererUiLanguage).mockRejectedValueOnce(
      new RendererLanguageLoadError(completion.promise)
    )

    const selection = selectUiLanguage('zh')
    await vi.advanceTimersByTimeAsync(1_000)
    sharedBrowserLanguage = 'en'
    completion.resolve('zh')

    await expect(selection).resolves.toBe(false)
    expect(sharedBrowserLanguage).toBe('en')
    expect(useAppStore.getState().settings?.uiLanguage).toBe('system')
  })

  it('skips a late write when another desktop window updates the stored language during download', async () => {
    vi.useFakeTimers()
    seedSettings('system')
    const completion = deferred<string>()
    vi.mocked(loadRendererUiLanguage).mockRejectedValueOnce(
      new RendererLanguageLoadError(completion.promise)
    )

    const selection = selectUiLanguage('zh')
    await vi.advanceTimersByTimeAsync(1_000)
    useAppStore.setState((state) => ({
      settings: state.settings ? { ...state.settings, uiLanguage: 'fr' } : null
    }))
    completion.resolve('zh')

    await expect(selection).resolves.toBe(false)
    expect(useAppStore.getState().settings?.uiLanguage).toBe('fr')
  })

  it('does not let a superseded slow download overwrite a newer selection in the same tab', async () => {
    vi.useFakeTimers()
    seedSettings('system')
    const slowChinese = deferred<string>()
    vi.mocked(loadRendererUiLanguage)
      .mockRejectedValueOnce(new RendererLanguageLoadError(slowChinese.promise))
      .mockResolvedValueOnce('fr')

    const first = selectUiLanguage('zh')
    await vi.advanceTimersByTimeAsync(1_000)
    const second = selectUiLanguage('fr')
    await expect(second).resolves.toBe(true)
    expect(useAppStore.getState().settings?.uiLanguage).toBe('fr')

    await vi.advanceTimersByTimeAsync(4_000)
    await expect(first).resolves.toBe(false)

    slowChinese.resolve('zh')
    await vi.advanceTimersByTimeAsync(0)
    expect(useAppStore.getState().settings?.uiLanguage).toBe('fr')
  })

  it('skips a late commit when the picker unmounts before a slow catalog finishes', async () => {
    vi.useFakeTimers()
    seedSettings('system')
    let mounted = true
    const completion = deferred<string>()
    vi.mocked(loadRendererUiLanguage).mockRejectedValueOnce(
      new RendererLanguageLoadError(completion.promise)
    )

    const selection = selectUiLanguage('zh', () => mounted)
    await vi.advanceTimersByTimeAsync(1_000)
    mounted = false
    completion.resolve('zh')

    await expect(selection).resolves.toBe(false)
    expect(useAppStore.getState().settings?.uiLanguage).toBe('system')
  })

  it('still commits a newer same-tab selection when an earlier same-tab save finishes mid-download', async () => {
    const savingJapanese = deferred()
    const finishJapanese = deferred()
    const frenchCatalog = deferred<string>()
    vi.mocked(loadRendererUiLanguage).mockImplementation(async (language) => {
      if (language === 'fr') {
        return frenchCatalog.promise
      }
      return 'ja'
    })
    seedSettings('en', async (updates) => {
      if (updates.uiLanguage === 'ja') {
        savingJapanese.resolve()
        await finishJapanese.promise
      }
    })

    const japanese = selectUiLanguage('ja')
    await savingJapanese.promise
    const french = selectUiLanguage('fr')
    finishJapanese.resolve()
    await japanese
    frenchCatalog.resolve('fr')

    await expect(french).resolves.toBe(true)
    expect(useAppStore.getState().settings?.uiLanguage).toBe('fr')
  })

  it('skips a stale commit in the web client when another tab writes during an overlapping same-tab save', async () => {
    let sharedBrowserLanguage: UiLanguage = 'en'
    setWebClientEnvironment(true, () => sharedBrowserLanguage)
    const savingJapanese = deferred()
    const finishJapanese = deferred()
    const chineseCatalog = deferred<string>()
    vi.mocked(loadRendererUiLanguage).mockImplementation(async (language) => {
      if (language === 'zh') {
        return chineseCatalog.promise
      }
      return 'ja'
    })
    seedSettings('en', async (updates) => {
      if (updates.uiLanguage === 'ja') {
        sharedBrowserLanguage = 'ja'
        savingJapanese.resolve()
        await finishJapanese.promise
        return
      }
      if (updates.uiLanguage) {
        sharedBrowserLanguage = updates.uiLanguage
      }
    })

    const japanese = selectUiLanguage('ja')
    await savingJapanese.promise
    const chinese = selectUiLanguage('zh')
    sharedBrowserLanguage = 'fr'
    finishJapanese.resolve()
    await japanese
    chineseCatalog.resolve('zh')

    await expect(chinese).resolves.toBe(false)
    expect(sharedBrowserLanguage).toBe('fr')
    expect(useAppStore.getState().settings?.uiLanguage).toBe('ja')
  })
})

describe('useUiLanguageSelection error invalidation', () => {
  it('clears a timeout error after late recovery and does not re-show it if another window switches back', async () => {
    vi.useFakeTimers()
    seedSettings('en')
    const completion = deferred<string>()
    vi.mocked(loadRendererUiLanguage).mockRejectedValueOnce(
      new RendererLanguageLoadError(completion.promise)
    )

    const { result } = renderHook(() =>
      useUiLanguageSelection({ onboarding: false, onClose: () => {}, disabled: false })
    )

    await act(async () => {
      const pendingChoice = result.current.choose('zh', '中文（简体）')
      await vi.advanceTimersByTimeAsync(5_000)
      await pendingChoice
    })
    expect(result.current.error).toBe('Could not change language. Try again.')

    await act(async () => {
      completion.resolve('zh')
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(useAppStore.getState().settings?.uiLanguage).toBe('zh')
    expect(result.current.error).toBeNull()

    act(() => {
      useAppStore.setState((state) => ({
        settings: state.settings ? { ...state.settings, uiLanguage: 'en' } : null
      }))
    })
    expect(result.current.error).toBeNull()
  })
})
