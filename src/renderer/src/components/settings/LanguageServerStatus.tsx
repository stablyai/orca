import { translate } from '@/i18n/i18n'
import { SettingsBadge } from './SettingsFormControls'
import type {
  LanguageServerId,
  LanguageServerProbe
} from '../../../../shared/language-server-types'

const KEY = 'auto.components.settings.RepositoryLanguageServersSection'

function runtimeHint(serverId: LanguageServerId | undefined): string | null {
  // Why: Laravel Sail and other Docker setups often have no PHP on the host, which the PHAR needs.
  return serverId === 'phpactor'
    ? translate(
        `${KEY}.phpactorNeedsPhp`,
        'Phpactor needs PHP 8.1 or newer on PATH. Intelephense only needs Node.js.'
      )
    : null
}

export function LanguageServerStatus({
  probe,
  serverId
}: {
  probe: LanguageServerProbe | undefined
  serverId?: LanguageServerId
}): React.JSX.Element | null {
  if (!probe) {
    return null
  }
  switch (probe.status) {
    case 'bundled':
      return <SettingsBadge>{translate(`${KEY}.bundled`, 'Bundled')}</SettingsBadge>
    case 'installed':
      return (
        <SettingsBadge>{probe.version || translate(`${KEY}.installed`, 'Installed')}</SettingsBadge>
      )
    case 'missing': {
      if (!probe.detail) {
        return (
          <SettingsBadge tone="muted">
            {translate(`${KEY}.notInstalled`, 'Not installed')}
          </SettingsBadge>
        )
      }
      const hint = runtimeHint(serverId)
      return (
        <>
          <SettingsBadge tone="muted">
            {translate(`${KEY}.cannotRun`, "Found but can't run")}
          </SettingsBadge>
          <span className="mt-1 block break-words font-mono">{probe.detail}</span>
          {hint && <span className="mt-1 block">{hint}</span>}
        </>
      )
    }
    case 'unsupported-host':
      return null
  }
}
