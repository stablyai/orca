import { MobileSwitch } from '../components/controls/MobileSwitch'
import { ListRow } from '../components/list/ListGroup'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { SettingsSection } from '../settings/settings-screen-frame'
import type { PhoneMcpServer } from './mcp-server-operations'

/** Whether a command server runs once for every agent. */
export function McpServerSharedProcessSection({
  server,
  disabled,
  onChange
}: {
  server: PhoneMcpServer
  disabled: boolean
  onChange: (shared: boolean) => void
}) {
  const t = useMobileTranslation()
  return (
    <SettingsSection title={t('mcpServers.advanced', 'Advanced')}>
      <ListRow
        title={t('mcpServers.sharedProcess', 'Share one process across agents')}
        wrapTitle
        subtitle={t(
          'mcpServers.sharedProcessNote',
          'Uses less memory. Runs outside the workspace folder.'
        )}
        accessory={
          <MobileSwitch
            value={server.sharedProcess}
            disabled={disabled}
            accessibilityLabel={t('mcpServers.sharedProcess', 'Share one process across agents')}
            onValueChange={onChange}
          />
        }
      />
    </SettingsSection>
  )
}
