import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { Badge } from '@/components/ui/badge'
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
        alignTop={!routingEnabled}
        note={
          !routingEnabled ? (
            <div
              role="note"
              className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground"
            >
              <span
                aria-hidden="true"
                className="size-1.5 shrink-0 rounded-full bg-muted-foreground"
              />
              <span>
                {t(
                  'settings.browser.sshWorkspaceRouting.deviceAgentControlPausedNote',
                  'SSH agent browser control paused while using this device.'
                )}
              </span>
            </div>
          ) : undefined
        }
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
                  'Route traffic and DNS through the SSH host.'
                )
              },
              {
                value: 'device',
                label: t('settings.browser.sshWorkspaceRouting.optionDevice', 'This device'),
                tooltip: t(
                  'settings.browser.sshWorkspaceRouting.optionDeviceTooltip',
                  "Use this device's network (pauses SSH agent control)."
                )
              }
            ]}
          />
        }
      />
      {disabledTargetIds.length > 0 ? (
        <div className="border-t border-border/60 pt-2 pb-2.5">
          {/* Past five hosts they scroll under the row, at about five and a half rows. */}
          <div
            className={cn(
              'flex flex-col gap-1.5',
              disabledTargetIds.length > SETTINGS_GROUP_SCROLL_ROW_LIMIT &&
                'max-h-[7.5rem] scrollbar-sleek scrollbar-sleek-persistent overflow-y-auto overscroll-contain'
            )}
          >
            {disabledTargetIds.map((targetId) => (
              <div
                key={targetId}
                className="flex items-center justify-between gap-2 text-xs text-foreground"
              >
                <div className="flex min-w-0 items-center gap-1.5">
                  <span className="min-w-0 truncate">
                    {sshTargetLabels.get(targetId) ?? targetId}
                  </span>
                  <Badge variant="compactMuted">
                    {t(
                      'settings.browser.sshWorkspaceRouting.agentControlPausedBadge',
                      'Agent control paused'
                    )}
                  </Badge>
                </div>
                <Button
                  type="button"
                  variant="link"
                  size="inlineText"
                  className="shrink-0"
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
