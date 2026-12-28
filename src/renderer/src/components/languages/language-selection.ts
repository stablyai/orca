import { toast } from 'sonner'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import {
  isPluginUiLanguage,
  normalizeUiLanguage,
  type UiLanguage
} from '../../../../shared/i18n/ui-language'
import { loadRendererUiLanguage, RendererLanguageLoadError, translate } from '@/i18n/i18n'
import { useLanguageReadiness } from '@/i18n/language-readiness'
import { useAppStore } from '@/store'

const LATE_LOAD_GRACE_MS = 5_000

type LanguageBaseline = {
  storeLanguage: UiLanguage | undefined
  commitSeq: number
}

let selectionRevision = 0
let saving: Promise<void> = Promise.resolve()
let selfCommitSeq = 0
let lastSelfCommittedLanguage: UiLanguage | undefined

export const uiLanguageSelectionRevision = (): number => selectionRevision

function readLanguageBaseline(): LanguageBaseline {
  return {
    storeLanguage: useAppStore.getState().settings?.uiLanguage,
    commitSeq: selfCommitSeq
  }
}

function enqueueCommit(
  revision: number,
  next: UiLanguage,
  canCommit: () => boolean,
  baseline: LanguageBaseline
): Promise<boolean> {
  const result = saving.then(async () => {
    if (revision !== selectionRevision || !canCommit()) {
      return false
    }
    const { settings } = useAppStore.getState()
    if (!settings) {
      throw new Error('Settings unavailable')
    }
    const ownCommitRan = selfCommitSeq !== baseline.commitSeq
    const matchesStore =
      baseline.storeLanguage === undefined ||
      settings.uiLanguage === baseline.storeLanguage ||
      (ownCommitRan && settings.uiLanguage === lastSelfCommittedLanguage)
    if (!matchesStore) {
      return false
    }
    const current = settings.uiLanguage
    await useAppStore.getState().updateSettingsOrThrow({
      uiLanguage: next,
      languagePackSuggestionShown: true,
      ...(isPluginUiLanguage(next) && !isPluginUiLanguage(current)
        ? { uiLanguageBeforePlugin: current }
        : {})
    })
    selfCommitSeq += 1
    lastSelfCommittedLanguage = normalizeUiLanguage(next)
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

export async function selectUiLanguage(
  next: UiLanguage,
  canCommit: () => boolean = () => true
): Promise<boolean> {
  const revision = ++selectionRevision
  const baseline = readLanguageBaseline()
  if (!isPluginUiLanguage(next)) {
    try {
      await loadRendererUiLanguage(next)
    } catch (error) {
      if (revision !== selectionRevision || !canCommit()) {
        return false
      }
      if (!(error instanceof RendererLanguageLoadError)) {
        throw error
      }
      const locale = await withTimeout<string | null>(error.completion, LATE_LOAD_GRACE_MS, null)
      if (locale === null) {
        if (revision !== selectionRevision || !canCommit()) {
          return false
        }
        // Still commit if the in-flight catalog finishes after the picker unlocks.
        void error.completion.then(
          () => enqueueCommit(revision, next, canCommit, baseline).catch(() => undefined),
          () => undefined
        )
        throw error
      }
    }
  }
  return enqueueCommit(revision, next, canCommit, baseline)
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
