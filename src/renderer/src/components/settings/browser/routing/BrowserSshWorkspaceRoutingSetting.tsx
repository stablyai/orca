import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { Button } from '@/components/ui/button'
import { BROWSER_SSH_WORKSPACE_ROUTING_SETTINGS_TARGET_ID } from '@/components/settings/navigation/settings-navigation-types'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { SETTINGS_GROUP_SCROLL_ROW_LIMIT } from '../../section-layout/SettingsGroup'
import { cn } from '@/lib/class-names'
import { SettingsRow, SettingsSegmentedControl } from '../../form-controls/SettingsFormControls'
import {
  getBrowserSshWorkspaceRoutingDescription,
  getBrowserSshWorkspaceRoutingTitle
} from './browser-ssh-workspace-routing-copy'
import { getBrowserPaneSettingKeywords } from '../browser-pane-search'

type BrowserSshWorkspaceRoutingSettingProps = {
  settings: Pick<
    GlobalSettings,
    'browserSshWorkspaceRoutingEnabled' | 'browserSshWorkspaceRoutingDisabledTargetIds'
  >
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

export function BrowserSshWorkspaceRoutingSetting({
  settings,
  updateSettings
}: BrowserSshWorkspaceRoutingSettingProps): React.JSX.Element {
  const t = useTranslate()
  const title = getBrowserSshWorkspaceRoutingTitle(t)
  const description = getBrowserSshWorkspaceRoutingDescription(t)
  const sshTargetLabels = useAppStoreKey('sshTargetLabels')
  const disabledTargetIds = settings.browserSshWorkspaceRoutingDisabledTargetIds ?? []
  // Older profiles omit the flag and default SSH workspaces to routed egress.
  const routingEnabled = settings.browserSshWorkspaceRoutingEnabled !== false

  return (
    <SearchableSetting
      id={BROWSER_SSH_WORKSPACE_ROUTING_SETTINGS_TARGET_ID}
      title={title}
      description={description}
      keywords={getBrowserPaneSettingKeywords('sshWorkspaceRouting')}
    >
      <SettingsRow
        label={title}
        description={description}
        control={
          <SettingsSegmentedControl
            size="sm"
            ariaLabel={title}
            value={routingEnabled ? 'host' : 'device'}
            onChange={(value) =>
              updateSettings({ browserSshWorkspaceRoutingEnabled: value === 'host' })
            }
            options={[
              {
                value: 'host',
                label: t('settings.browser.sshWorkspaceRouting.optionHost', 'SSH host'),
                tooltip: t(
                  'settings.browser.sshWorkspaceRouting.optionHostTooltip',
                  "Traffic and DNS go through the workspace's SSH host."
                )
              },
              {
                value: 'device',
                label: t('settings.browser.sshWorkspaceRouting.optionDevice', 'This device'),
                tooltip: t(
                  'settings.browser.sshWorkspaceRouting.optionDeviceTooltip',
                  "Pages browse from this machine's network. Agents on SSH hosts cannot control these tabs."
                )
              }
            ]}
          />
        }
      />
      {!routingEnabled ? (
        <div
          role="note"
          className="mt-2 mb-1 rounded-md border border-border/70 bg-muted/35 px-3 py-2 text-xs text-muted-foreground"
        >
          {t(
            'settings.browser.sshWorkspaceRouting.deviceAgentControlPausedNote',
            'Agent browser control is paused for SSH hosts while browsing from this device. Saved host permissions stay on.'
          )}
        </div>
      ) : null}
      {disabledTargetIds.length > 0 ? (
        <div className="mt-2 flex flex-col gap-1.5">
          <div className="text-xs text-muted-foreground">
            {t(
              'settings.browser.sshWorkspaceRouting.disabledHosts',
              'Hosts browsing from this device instead:'
            )}
          </div>
          {/* Past five hosts they scroll under the label, at about five and a half rows. */}
          <div
            className={cn(
              'flex flex-col gap-1.5',
              disabledTargetIds.length > SETTINGS_GROUP_SCROLL_ROW_LIMIT &&
                'max-h-[7.5rem] scrollbar-sleek scrollbar-sleek-persistent overflow-y-auto overscroll-contain'
            )}
          >
            {disabledTargetIds.map((targetId) => (
              <div key={targetId} className="flex items-center gap-2 text-xs text-foreground">
                <span className="min-w-0 truncate">
                  {sshTargetLabels.get(targetId) ?? targetId}
                </span>
                <Button
                  type="button"
                  variant="link"
                  size="xs"
                  className="h-auto px-0"
                  onClick={() =>
                    updateSettings({
                      browserSshWorkspaceRoutingDisabledTargetIds: disabledTargetIds.filter(
                        (id) => id !== targetId
                      )
                    })
                  }
                >
                  {t('settings.browser.sshWorkspaceRouting.useHost', 'Use SSH host')}
                </Button>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </SearchableSetting>
  )
}
