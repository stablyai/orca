import { toast } from 'sonner'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import {
  isPluginUiLanguage,
  normalizeUiLanguage,
  type UiLanguage
} from '../../../../shared/i18n/ui-language'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { loadRendererUiLanguage, RendererLanguageLoadError, translate } from '@/i18n/i18n'
import { useLanguageReadiness } from '@/i18n/language-readiness'
import { useAppStore } from '@/store'

let selectionRevision = 0
let saving: Promise<void> = Promise.resolve()

export const uiLanguageSelectionRevision = (): number => selectionRevision

export async function selectUiLanguage(
  next: UiLanguage,
  canCommit: () => boolean = () => true
): Promise<boolean> {
  const revision = ++selectionRevision
  let expectedBrowserLanguage: UiLanguage | undefined
  if (!isPluginUiLanguage(next)) {
    const browserLanguage = isWebClientLocation()
      ? window.api.settings.getSync()?.uiLanguage
      : undefined
    try {
      await loadRendererUiLanguage(next)
    } catch (error) {
      if (!(error instanceof RendererLanguageLoadError)) {
        throw error
      }
      const locale = await withTimeout<string | null>(error.completion, 5_000, null)
      if (locale === null) {
        throw error
      }
      expectedBrowserLanguage = browserLanguage
    }
  }
  const result = saving.then(async () => {
    if (revision !== selectionRevision || !canCommit()) {
      return false
    }
    // Other tabs can update the shared preference without updating this tab's store.
    if (
      expectedBrowserLanguage !== undefined &&
      window.api.settings.getSync()?.uiLanguage !== expectedBrowserLanguage
    ) {
      return false
    }
    const { settings } = useAppStore.getState()
    if (!settings) {
      throw new Error('Settings unavailable')
    }
    const current = settings.uiLanguage
    await useAppStore.getState().updateSettingsOrThrow({
      uiLanguage: next,
      languagePackSuggestionShown: true,
      ...(isPluginUiLanguage(next) && !isPluginUiLanguage(current)
        ? { uiLanguageBeforePlugin: current }
        : {})
    })
    if (next === current && useLanguageReadiness.getState().error) {
      useLanguageReadiness.getState().retryLanguageLoad()
    }
    return revision === selectionRevision && useAppStore.getState().settings?.uiLanguage === next
  })
  saving = result.then(
    () => undefined,
    () => undefined
  )
  return result
}

export async function restorePreviousUiLanguage(canCommit?: () => boolean): Promise<boolean> {
  const previous = normalizeUiLanguage(
    useAppStore.getState().settings?.uiLanguageBeforePlugin ?? 'en'
  )
  return selectUiLanguage(previous, canCommit)
}

export function showLanguageChanged(name: string): void {
  toast.success(translate('languages.nowUsing', 'Now using {{language}}', { language: name }), {
    id: 'language-changed',
    duration: 12000,
    action: {
      label: translate('languages.switchBack', 'Switch back'),
      onClick: () => void restorePreviousUiLanguage().catch(showLanguageSelectionError)
    }
  })
}

export function showLanguageSelectionError(): void {
  toast.error(translate('languages.changeFailed', 'Could not change language. Try again.'))
}
