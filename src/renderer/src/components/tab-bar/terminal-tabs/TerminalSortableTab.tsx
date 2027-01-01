import { useMemo } from 'react'
import { customAcpAgentIcon } from '#shared/acp/custom-acp-agent-icon'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import {
  isRuntimeHostContactRevokedVerdict,
  runtimeHostContactForEntry
} from '#shared/remote-runtime/host-status/runtime-host-contact'
import {
  lastVerifiedRuntimeStatus,
  type RuntimeEnvironmentStatus
} from '#shared/remote-runtime/host-status/runtime-host-status'
import { isWebTerminalSurfaceTabId } from '#shared/workspace-layout/terminal-surface-id'
import { useHostAgentMenuSettings } from '@/runtime/agent-launch-settings/use-host-agent-launch-preferences'
import { getRemoteRuntimePtyEnvironmentId } from '@/runtime/hosted-terminals/identity/remote-runtime-pty-owner'
import { getRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { useMirroredCustomCliAgentId } from '@/runtime/web-session-tabs-sync/terminal-handles/mirrored-terminal-tab-index'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { CustomCliIcon, useCustomCliLaunchIdentity } from '@/components/agent/icons/CustomCliIcon'
import { useTabAgentIdentity } from '@/lib/agent-session/tab-identity/use-tab-agent'
import SortableTab from './SortableTab'
import type { SortableTabProps } from './sortable-tab-props'
import type { TerminalTab } from '#shared/workspace-layout/terminal-tab-types'

type TerminalSortableTabProps = Omit<SortableTabProps, 'tab' | 'agent'> & { tab: TerminalTab }

function selectRuntimeId(entry: RuntimeEnvironmentStatus | undefined): string | null {
  return lastVerifiedRuntimeStatus(entry)?.runtimeId ?? null
}

function selectContact(entry: RuntimeEnvironmentStatus | undefined): string {
  const contact = runtimeHostContactForEntry(entry)
  return `${entry?.connectionGeneration}:${entry?.hostContactEpoch}:${isRuntimeHostContactRevokedVerdict(contact)}`
}

function usePairedCustomCliConfig(id: string | null, environmentId: string | null) {
  const active = Boolean(id && environmentId)
  const runtimeId = useRuntimeHostStatusSelector(active ? environmentId : null, selectRuntimeId)
  const contact = useRuntimeHostStatusSelector(active ? environmentId : null, selectContact)
  const pairingRevision =
    active && environmentId ? getRuntimeEnvironmentRevision(environmentId) : undefined
  const owner = useMemo(
    () =>
      active && environmentId
        ? {
            executionHostId: toRuntimeExecutionHostId(environmentId),
            pairingRevision,
            runtimeId,
            contact
          }
        : null,
    [active, environmentId, pairingRevision, runtimeId, contact]
  )
  const { settings } = useHostAgentMenuSettings(owner, null, active, false)
  return active && id
    ? settings?.customCliAgents?.find((candidate) => candidate.id === id)
    : undefined
}

/** A terminal pane can change agents, so its identity is inferred from live pane signals. */
export default function TerminalSortableTab(props: TerminalSortableTabProps): React.JSX.Element {
  const signalTab =
    props.signalTitle !== undefined && props.signalTitle !== props.tab.title
      ? { ...props.tab, title: props.signalTitle }
      : props.tab
  const { agent, focusedPaneKey, processShellForeground, ptyId } = useTabAgentIdentity(signalTab)
  const custom = useCustomCliLaunchIdentity(
    processShellForeground || isWebTerminalSurfaceTabId(props.tab.id) ? null : focusedPaneKey,
    agent
  )
  // A mirror may be drawn by layout frames. Only the live handle identifies both the command and its host.
  const id = useMirroredCustomCliAgentId(ptyId)
  const environmentId = id && ptyId ? getRemoteRuntimePtyEnvironmentId(ptyId) : null
  const usePaired = Boolean(id && environmentId && !props.identityIcon)
  const pairedConfig = usePairedCustomCliConfig(
    usePaired ? (id ?? null) : null,
    usePaired ? environmentId : null
  )
  const identityIcon =
    props.identityIcon ??
    (usePaired ? (
      pairedConfig && id ? (
        <CustomCliIcon
          agent={id}
          displayName={pairedConfig.name}
          icon={customAcpAgentIcon(pairedConfig)}
        />
      ) : undefined
    ) : custom ? (
      <CustomCliIcon {...custom} />
    ) : undefined)
  const identityDetail =
    props.identityDetail ??
    (props.identityIcon ? undefined : usePaired ? pairedConfig?.name : custom?.displayName)
  return (
    <SortableTab
      {...props}
      agent={agent}
      identityIcon={identityIcon}
      identityDetail={identityDetail}
    />
  )
}
