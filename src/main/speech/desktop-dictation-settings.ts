import { dictationTextSettingsFor } from '../../shared/speech/dictation/dictation-cleanup'
import type { DictationTextSettings } from '../../shared/speech/dictation/dictation-text-pipeline'
import { getMainSystemLocale } from '../i18n/main-i18n'
import type { Store } from '../persistence/loading-store/store'
import type { CommitMessageAgentEnvironmentResolvers } from '../text-generation/execution/commit-message-agent-environment'
import type { DictationCleanupDeps } from './dictation-cleanup-service'
import { dictationUiLocale } from './dictation-ui-locale'

type SettingsStore = Pick<Store, 'getSettings'>

/** The desktop's text settings for one dictation, with the app locale its menus use. */
export function desktopTextSettings(store: SettingsStore): Partial<DictationTextSettings> {
  const settings = store.getSettings()
  return dictationTextSettingsFor(settings, dictationUiLocale(settings, getMainSystemLocale()))
}

export function desktopCleanupDeps(
  store: SettingsStore,
  getAgentEnvResolvers: () => CommitMessageAgentEnvironmentResolvers | undefined
): DictationCleanupDeps {
  return {
    getSettings: () => store.getSettings(),
    getAgentEnvResolvers,
    getSystemLocale: getMainSystemLocale
  }
}
