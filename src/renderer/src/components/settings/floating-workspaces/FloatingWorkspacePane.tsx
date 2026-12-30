import { useEffect, useId, useState } from 'react'
import { FolderOpen } from 'lucide-react'
import { toast } from 'sonner'
import { floatingWorkspaceUnavailableReason } from '@/store/workspaces/floating/floating-workspace-availability'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { FloatingTerminalTriggerLocation } from '#shared/ui-chrome/ui-chrome-types'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import {
  SettingsRow,
  SettingsSegmentedControl,
  SettingsSwitchRow
} from '../form-controls/SettingsFormControls'
import { getFloatingWorkspaceSearchEntries } from './floating-workspace-search'
import { matchesSettingsSearch } from '../search/settings-search'
import { useAppStore } from '../../../store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { SettingsGroup } from '../section-layout/SettingsGroup'

type FloatingWorkspacePaneProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

export function getFloatingWorkspaceDirectoryInputValue({
  configuredFloatingWorkspacePath,
  resolvedFloatingWorkspacePath
}: {
  configuredFloatingWorkspacePath: string
  resolvedFloatingWorkspacePath: string
}): string {
  const configuredPath = configuredFloatingWorkspacePath.trim()
  if (!configuredPath || configuredPath === '~') {
    return '~'
  }
  return resolvedFloatingWorkspacePath
}

export function FloatingWorkspacePane({
  settings,
  updateSettings
}: FloatingWorkspacePaneProps): React.JSX.Element | null {
  const t = useTranslate()
  const searchQuery = useAppStoreKey('settingsSearchQuery')
  const includeBrowser = !isWebClientLocation()
  // Pass the component's translator so a language change re-renders the reason.
  const unavailableReason = floatingWorkspaceUnavailableReason(t)
  const [resolvedFloatingWorkspacePath, setResolvedFloatingWorkspacePath] = useState('')
  const directoryInputId = useId()

  useEffect(() => {
    let cancelled = false
    void window.api.app
      .getFloatingTerminalCwd({
        path: settings.floatingTerminalCwd
      })
      .then((path) => {
        if (!cancelled) {
          setResolvedFloatingWorkspacePath(path)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setResolvedFloatingWorkspacePath('')
        }
      })
    return () => {
      cancelled = true
    }
  }, [settings.floatingTerminalCwd])

  const pickFloatingWorkspaceDirectory = async (): Promise<void> => {
    const path = await window.api.app.pickFloatingWorkspaceDirectory().catch(() => {
      toast.error(t('sessionHistory.settings.saveError', 'Could not save. Try again.'))
      return null
    })
    if (!path) {
      return
    }
    useAppStore.getState().recordFeatureInteraction('floating-workspace')
    updateSettings({ floatingTerminalCwd: path })
  }

  const directoryInputValue = getFloatingWorkspaceDirectoryInputValue({
    configuredFloatingWorkspacePath: settings.floatingTerminalCwd,
    resolvedFloatingWorkspacePath
  })

  const searchEntries = getFloatingWorkspaceSearchEntries({ includeBrowser })
  if (!matchesSettingsSearch(searchQuery, searchEntries)) {
    return null
  }

  return (
    <SettingsGroup>
      <SearchableSetting
        title={t('auto.components.settings.FloatingWorkspacePane.2374e81dd8', 'Floating workspace')}
        description={t(
          'auto.components.settings.FloatingWorkspacePane.37df688d6f',
          'Enable the floating workspace and choose where new tabs start.'
        )}
        keywords={searchEntries[0]?.keywords}
        className="divide-y divide-border"
      >
        <SettingsSwitchRow
          label={t(
            'auto.components.settings.FloatingWorkspacePane.172d1d75c3',
            'Enable floating workspace'
          )}
          description={
            unavailableReason ??
            t(
              'auto.components.settings.FloatingWorkspacePane.41eb95f7f0',
              'Shows the floating workspace button and panel.'
            )
          }
          disabled={unavailableReason !== null}
          checked={settings.floatingTerminalEnabled}
          onChange={() => {
            if (!settings.floatingTerminalEnabled) {
              useAppStore.getState().recordFeatureInteraction('floating-workspace')
            } else {
              useAppStore.getState().recordFeatureInteraction('floating-workspace-hidden')
            }
            updateSettings({
              floatingTerminalEnabled: !settings.floatingTerminalEnabled
            })
          }}
        />

        <SettingsRow
          alignTop
          htmlFor={directoryInputId}
          label={t(
            'auto.components.settings.FloatingWorkspacePane.7cedc178d6',
            'Terminal directory'
          )}
          description={t(
            'auto.components.settings.FloatingWorkspacePane.81afb79785',
            'New floating terminals start here. Notes stay in Orca’s floating workspace.'
          )}
          control={
            <div className="flex w-72 max-w-full gap-2">
              <Input
                id={directoryInputId}
                value={directoryInputValue}
                readOnly
                placeholder="~"
                className="min-w-0 flex-1"
              />
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label={t(
                  'auto.components.settings.FloatingWorkspacePane.505001823e',
                  'Choose floating workspace directory'
                )}
                onClick={() => void pickFloatingWorkspaceDirectory()}
              >
                <FolderOpen className="size-4" />
              </Button>
            </div>
          }
        />

        <SettingsRow
          label={t(
            'auto.components.settings.FloatingWorkspacePane.b9c2a85346',
            'Toggle button location'
          )}
          description={t(
            'auto.components.settings.FloatingWorkspacePane.3c900e26e5',
            'The keyboard shortcut works regardless of where the toggle is shown.'
          )}
          control={
            <SettingsSegmentedControl<FloatingTerminalTriggerLocation>
              ariaLabel={t(
                'auto.components.settings.FloatingWorkspacePane.b9c2a85346',
                'Toggle button location'
              )}
              value={settings.floatingTerminalTriggerLocation ?? 'floating-button'}
              onChange={(floatingTerminalTriggerLocation) => {
                updateSettings({ floatingTerminalTriggerLocation })
                useAppStore.getState().recordFeatureInteraction('floating-workspace')
              }}
              options={[
                {
                  value: 'floating-button',
                  label: t(
                    'auto.components.settings.FloatingWorkspacePane.73ac917638',
                    'Floating button'
                  )
                },
                {
                  value: 'status-bar',
                  label: t(
                    'auto.components.settings.FloatingWorkspacePane.dd7eb9270a',
                    'Status bar'
                  )
                }
              ]}
            />
          }
        />
      </SearchableSetting>
    </SettingsGroup>
  )
}
