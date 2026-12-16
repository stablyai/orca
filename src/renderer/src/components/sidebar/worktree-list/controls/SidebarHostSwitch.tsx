import React from 'react'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { ALL_EXECUTION_HOSTS_SCOPE } from '../../../../../../shared/execution-host/execution-host'
import { translateHostDisplayLabel } from '../../../../runtime/hosts/display/execution-host-label'
import { useSidebarHostScopeOptions } from './use-sidebar-host-scope-options'
import {
  sidebarHostSwitchHosts,
  sidebarHostSwitchValue,
  type SidebarHostSwitchChoice
} from './sidebar-host-switch'
import { applySidebarHostSwitchChoice } from './sidebar-host-switch-action'

const ITEM_CLASS = 'min-w-0 grow basis-0'

export function SidebarHostSwitch(): React.JSX.Element | null {
  const t = useTranslate()
  const { hostOptions } = useSidebarHostScopeOptions()
  const visibleWorkspaceHostIds = useAppStoreKey('visibleWorkspaceHostIds')
  const hosts = sidebarHostSwitchHosts(hostOptions)
  if (hosts.length === 0) {
    return null
  }
  const value = sidebarHostSwitchValue(hostOptions, visibleWorkspaceHostIds) ?? ''
  const allLabel = t('auto.components.sidebar.sidebarHostOptions.3e102f111c', 'All hosts')
  return (
    <div className="mx-3 mb-1.5 flex shrink-0">
      <ToggleGroup
        type="single"
        variant="segmented-pill"
        spacing={0.5}
        className="w-full"
        value={value}
        aria-label={t('auto.components.sidebar.SidebarHostSwitch.label', 'Show projects from')}
        // Radix clears the value when the pressed item is pressed again; keep one choice. All
        // pressed again still clears a saved filter that only happens to cover every host.
        onValueChange={(next) => {
          const choice: SidebarHostSwitchChoice | undefined =
            next === ALL_EXECUTION_HOSTS_SCOPE ||
            (next === '' && value === ALL_EXECUTION_HOSTS_SCOPE && visibleWorkspaceHostIds)
              ? ALL_EXECUTION_HOSTS_SCOPE
              : hosts.find((host) => host.id === next)?.id
          if (choice) {
            applySidebarHostSwitchChoice(hostOptions, choice)
          }
        }}
      >
        {hosts.map((host) => {
          const label = translateHostDisplayLabel(host, t)
          return (
            <ToggleGroupItem key={host.id} value={host.id} title={label} className={ITEM_CLASS}>
              <span className="truncate">{label}</span>
            </ToggleGroupItem>
          )
        })}
        <ToggleGroupItem value={ALL_EXECUTION_HOSTS_SCOPE} title={allLabel} className={ITEM_CLASS}>
          <span className="truncate">
            {t('auto.components.sidebar.SidebarHostSwitch.all', 'All')}
          </span>
        </ToggleGroupItem>
      </ToggleGroup>
    </div>
  )
}
