import type { SettingsSearchEntry } from '../search/settings-search'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { isLinuxUserAgent, isMacUserAgent } from '@/app-shell/platform/user-agent-platform'

export const REX_BACKEND_SETTINGS_SECTION_ID = 'rex-backend'

export function getRexBackendSearchEntry(t: Translate = translate): SettingsSearchEntry {
  return {
    targetSectionId: REX_BACKEND_SETTINGS_SECTION_ID,
    title: t('settings.terminal.rexBackend.title', 'Terminal backend (experimental)'),
    description: t(
      'settings.terminal.rexBackend.description',
      'Rex requires a running local Rex Server and the approved Ghostty WASM artifact. Only supported new local terminals use Rex; existing sessions keep their backend.'
    ),
    keywords: [t('settings.terminal.rexBackend.rex', 'Rex')]
  }
}

// Why: Settings search must offer the Rex control exactly where the Terminal pane shows it.
export function isRexBackendSettingAvailable(
  target: { kind: string } | undefined,
  userAgent?: string
): boolean {
  return (
    (!target || target.kind === 'local') &&
    (isMacUserAgent(userAgent) || isLinuxUserAgent(userAgent))
  )
}
