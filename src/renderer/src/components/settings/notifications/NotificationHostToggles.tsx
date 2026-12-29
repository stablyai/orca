import { useMemo } from 'react'
import { ChevronDown, Server } from 'lucide-react'
import type { NotificationSourceId } from '../../../../../shared/notifications/notification-settings-types'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../../ui/collapsible'
import { NotificationSettingToggle } from './NotificationSettingToggle'
import { useNotificationSourceOptions } from './use-notification-source-options'
import { pickerExecutionHosts } from '../../../../../shared/execution-host/managed-orcad-execution-host'
import { useTranslate } from '@/i18n/use-translate'
import {
  translateExecutionHostDetail,
  translateHostDisplayLabel
} from '../../../runtime/hosts/display/execution-host-label'
import { useBoundedHostRows } from '../../host-picker/use-bounded-host-rows'
import { HostListSearchField } from '../../host-picker/HostListSearchField'
import { HostListOverflowNote } from '../../host-picker/HostListOverflowNote'
import {
  SETTINGS_GROUP_NESTED_INSET_CLASS,
  SettingsGroupScrollRows
} from '../section-layout/SettingsGroup'

type NotificationHostTogglesProps = {
  mutedNotificationSourceIds: readonly NotificationSourceId[]
  disabled: boolean
  /** Every id the toggled machine stands for: an SSH host and its managed server mute together. */
  onChange: (hostIds: readonly NotificationSourceId[], muted: boolean) => void
}

export function NotificationHostToggles({
  mutedNotificationSourceIds,
  disabled,
  onChange
}: NotificationHostTogglesProps): React.JSX.Element | null {
  const t = useTranslate()
  const sourceOptions = useNotificationSourceOptions()
  const hostOptions = useMemo(
    () =>
      pickerExecutionHosts(sourceOptions).map((host) => ({
        ...host,
        searchText: translateHostDisplayLabel(host, t)
      })),
    [sourceOptions, t]
  )
  const mutedSourceIds = new Set(mutedNotificationSourceIds)
  const isMuted = (host: (typeof hostOptions)[number]): boolean =>
    [host.id, ...(host.aliasHostIds ?? [])].some((id) => mutedSourceIds.has(id))
  const mutedHosts = hostOptions.filter(isMuted)
  const mutedCount = mutedHosts.length
  // Pin muted hosts so row limits cannot hide the switch needed to unmute.
  const rows = useBoundedHostRows(hostOptions, new Set(mutedHosts.map((host) => host.id)))
  // Keep an effective mute reachable after the last remote machine is removed.
  if (hostOptions.length <= 1 && mutedCount === 0) {
    return null
  }
  const title = t('auto.components.settings.NotificationHostToggles.machines', 'Machines')
  return (
    // One row: the host switches inside it are sub-fields, so they draw no rules of their own.
    // The trigger is a row too so this wrapper never flips into leaf-row padding when hosts mount.
    <div data-settings-row="">
      <Collapsible>
        <CollapsibleTrigger variant="row" data-settings-row="">
          <span className="min-w-0 space-y-0.5">
            <span className="flex items-center gap-2">
              <Server className="size-4" />
              {title}
            </span>
            <span className="block text-xs font-normal text-muted-foreground">
              {t(
                'auto.components.settings.NotificationHostToggles.machinesDescription',
                'Choose which machines can notify you here. Each paired server includes work routed through it.'
              )}
            </span>
          </span>
          <span className="flex shrink-0 items-center gap-2">
            {mutedCount > 0 && (
              <span className="text-xs text-muted-foreground">
                {t('auto.components.settings.NotificationHostToggles.offCount', '{{count}} off', {
                  count: mutedCount
                })}
              </span>
            )}
            <ChevronDown className="size-4 transition-transform group-data-[state=open]:rotate-180 motion-reduce:transition-none" />
          </span>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className={SETTINGS_GROUP_NESTED_INSET_CLASS}>
            {rows.searchable ? (
              <HostListSearchField value={rows.query} onChange={rows.setQuery} />
            ) : null}
            <SettingsGroupScrollRows preserveRowState rowCount={rows.shown.length} label={title}>
              {rows.shown.map((host) => (
                <NotificationSettingToggle
                  key={host.id}
                  label={translateHostDisplayLabel(host, t)}
                  description={translateExecutionHostDetail(host.detail, t)}
                  checked={!isMuted(host)}
                  disabled={disabled}
                  onToggle={() => onChange([host.id, ...(host.aliasHostIds ?? [])], !isMuted(host))}
                />
              ))}
            </SettingsGroupScrollRows>
            <HostListOverflowNote hiddenCount={rows.hiddenCount} />
          </div>
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}
