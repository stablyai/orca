import { useState } from 'react'
import {
  getProjectHostSetupSelectionKey,
  type NeedsSetupProjectHostOption,
  type ProjectHostSetupOption
} from '@/lib/workspace/creation/project-host-setup-options'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import RunTargetCombobox from './RunTargetCombobox'
import { ConnectHostButton, NeedsSetupHostIcon, SetLocationButton } from './RunTargetRowActions'
import type { EphemeralVmRecipeOption, RunTargetHostOption } from './run-target-options'
import { useTranslate } from '@/i18n/use-translate'
import { needsSetupRowHint } from '../run-target-row-hints'
import type { OrcaCloudRunTargetAccess } from '../orca-cloud-run-target-access'
import type { OrcaCloudAvailability } from '../../../../../shared/workspace-setup/orca-yaml-hook-types'
import type { WslHostDistro } from '../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'

/** The last segment of a checkout path ("/Users/me/code/acme-web" → "acme-web"). */
function folderName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts.at(-1) ?? path
}

export default function WorkspaceRunTargetCombobox({
  hostOptions,
  hostValue,
  hostExecutionHostId,
  onHostChange,
  onConnectHost,
  onSetLocation,
  ...picker
}: {
  hostOptions: readonly ProjectHostSetupOption[]
  hostValue: string | null
  hostExecutionHostId?: ExecutionHostId | null
  onHostChange?: (setupId: string) => void
  onConnectHost?: (option: NeedsSetupProjectHostOption) => Promise<void> | void
  onSetLocation?: (option: NeedsSetupProjectHostOption) => void
  recipes: readonly EphemeralVmRecipeOption[]
  recipeValue: string | null
  onRecipeChange?: (recipeId: string | null) => void
  onAddRemoteServer?: () => void
  onAddSshHost?: () => void
  /** Fixtures/tests pin the entitlement; otherwise it is read from billing while the picker is open. */
  orcaCloudAccess?: OrcaCloudRunTargetAccess
  /** From main: drives the sign-in/upsell row when there is no Orca Cloud recipe. */
  orcaCloudAvailability?: OrcaCloudAvailability
  /**
   * The composer's pick: Orca Cloud is selected even while the account needs setup, which then
   * happens on a page after Start. Without it, a blocked account's pick runs the fix instead.
   */
  onSelectOrcaCloud?: () => void
  orcaCloudUnavailableReason?: string | null
  onAddWslDistro?: (distro: WslHostDistro) => void
  onManageHosts?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [connectingHosts, setConnectingHosts] = useState<ReadonlySet<ExecutionHostId>>(
    () => new Set()
  )
  const isSelected = (option: { id: string; hostId: ExecutionHostId }): boolean =>
    option.id === hostValue && (!hostExecutionHostId || option.hostId === hostExecutionHostId)
  const ready = hostOptions.filter((option) => option.kind === 'ready')
  const selected =
    ready.find(isSelected) ?? ready.find((option) => option.aliasSetups?.some(isSelected))

  const connectHost = async (option: NeedsSetupProjectHostOption): Promise<void> => {
    if (!onConnectHost || connectingHosts.has(option.hostId)) {
      return
    }
    setConnectingHosts((current) => new Set(current).add(option.hostId))
    try {
      // Started in this turn (a sync throw still clears the connecting state below).
      await onConnectHost(option)
    } finally {
      setConnectingHosts((current) => {
        const next = new Set(current)
        next.delete(option.hostId)
        return next
      })
    }
  }

  const options = hostOptions.map((option): RunTargetHostOption => {
    const id = getProjectHostSetupSelectionKey(option)
    const { hostId, label } = option
    if (option.kind === 'ready') {
      return {
        id,
        hostId,
        label,
        // No raw paths in the menu: the folder name, with the full path on hover.
        detail: folderName(option.path),
        detailTitle: option.path,
        searchText: `${option.path}\n${option.detail}`,
        available: true,
        onSelect: () => onHostChange?.(id)
      }
    }
    const connecting = connectingHosts.has(hostId)
    const connect = Boolean(option.connectAction && onConnectHost)
    const setLocation = option.canSetLocation && onSetLocation
    return {
      id,
      hostId,
      label,
      // Connect replaces the detail; Set location only appears while armed, so the detail stays (no hover jump).
      detail: connect ? '' : option.detail,
      searchText: option.detail,
      // Enter does what the row's inline action does: Connect is not a Tab stop of its own.
      description: needsSetupRowHint(
        option,
        { connect: Boolean(onConnectHost), setLocation: Boolean(onSetLocation), connecting },
        t
      ),
      available: false,
      icon: (
        <NeedsSetupHostIcon hostId={hostId} connecting={connecting} attention={option.attention} />
      ),
      onSelect: connect
        ? () => void connectHost(option)
        : setLocation
          ? () => setLocation(option)
          : undefined,
      // Connecting keeps the picker open, so the host can be picked once it's ready.
      keepOpen: connect,
      trailing: connect
        ? () => (
            <ConnectHostButton connecting={connecting} onConnect={() => void connectHost(option)} />
          )
        : setLocation
          ? (select, armed) =>
              armed ? <SetLocationButton hostLabel={label} onSetLocation={select} /> : null
          : undefined
    }
  })

  return (
    <RunTargetCombobox
      {...picker}
      // Right column of the composer: grow leftwards from the trigger so the menu stays inside
      // the dialog.
      align="end"
      hostOptions={options}
      selectedHostId={selected ? getProjectHostSetupSelectionKey(selected) : null}
    />
  )
}
