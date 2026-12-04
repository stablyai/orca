import type { SettingsSearchEntry } from '@/components/settings/search/settings-search'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

export function getHourTrackingSettingsSearchEntries(
  t: Translate = translate
): SettingsSearchEntry[] {
  return [
    {
      title: t('hourTracking.settings.title', 'Hour Tracking'),
      description: t(
        'hourTracking.settings.description',
        'Track coding, terminal, agent, review, and browsing hours across your workspaces.'
      ),
      keywords: [
        t('hourTracking.search.keywordHourTracking', 'hour tracking'),
        t('hourTracking.search.keywordTimeTracking', 'time tracking'),
        t('hourTracking.search.keywordWakaTime', 'wakatime'),
        t('hourTracking.search.keywordWakapi', 'wakapi')
      ]
    },
    {
      title: t('wakatime.settings.enableTitle', 'Enable WakaTime tracking'),
      description: t(
        'wakatime.settings.enableDescription',
        'Track coding, terminal, agent, diff review, and browsing time across local and remote workspaces.'
      ),
      keywords: [
        t('hourTracking.search.keywordHeartbeat', 'heartbeat'),
        t('hourTracking.search.keywordCodingTime', 'coding time')
      ]
    },
    {
      title: t('wakatime.settings.apiKeyTitle', 'API key'),
      description: t(
        'hourTracking.search.apiKeyDescription',
        'Configure your WakaTime API key or self-hosted endpoint.'
      ),
      keywords: [
        t('hourTracking.search.keywordApiKey', 'api key'),
        t('hourTracking.search.keywordToken', 'token')
      ]
    },
    {
      title: t('wakatime.settings.diagnosticsTitle', 'Diagnostics & Live Pipeline'),
      description: t(
        'hourTracking.search.diagnosticsDescription',
        'Health check, CLI version, queued heartbeats, and recent CLI calls.'
      ),
      keywords: [
        t('hourTracking.search.keywordHealthCheck', 'health check'),
        t('hourTracking.search.keywordDebug', 'debug')
      ]
    }
  ]
}
