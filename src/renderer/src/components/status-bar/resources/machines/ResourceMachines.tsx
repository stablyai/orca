import React, { useState, useSyncExternalStore } from 'react'
import { ChevronLeft, ChevronRight, Laptop, Server } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import { appStoreActions } from '@/store/actions'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { runtimeStatusForOverall } from '#shared/remote-runtime/host-status/runtime-host-connection-state'
import {
  isFollowableRelayedWslHost,
  isLoadableRelayedWslHost,
  isRemovedRelayedWslHost,
  relayedWslHostOf,
  subscribeRelayedWslHosts
} from '#shared/remote-runtime/relay/relayed-wsl-hosts'
import type { RuntimeEnvironmentStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import { noHostsMatchLabel } from '@/components/host-picker/host-picker-copy'
import { HostListOverflowNote } from '@/components/host-picker/HostListOverflowNote'
import { HostListSearchField } from '@/components/host-picker/HostListSearchField'
import { useBoundedHostRows } from '@/components/host-picker/use-bounded-host-rows'
import { useMachineLabels, type MachineLabel } from '../../usage/use-usage-host-options'
import { formatMemoryCompact } from '../popover/resource-memory-format'
import { RESOURCE_LIST_CLS } from '../popover/resource-usage-metrics'
import { useMachineLoad } from './use-machine-load'

const STRAINED_PERCENT = 85
const CRITICAL_PERCENT = 95

const connectionOf = (entry: RuntimeEnvironmentStatus | undefined) =>
  entry?.snapshot?.blockedReason === 'incompatible'
    ? 'update-required'
    : runtimeStatusForOverall(runtimeHostConnectionStateForEntry(entry))

/** What a relayed WSL host's paired machine says of it; null leaves it to the runtime status, as for any other machine. */
function relayedConnectionOf({
  hostId,
  environmentId
}: MachineLabel): 'update-required' | 'connecting' | 'disconnected' | null {
  const relayed = relayedWslHostOf(hostId)
  if (!relayed) {
    return isRemovedRelayedWslHost(environmentId) ? 'disconnected' : null
  }
  if (relayed.needsUpdate) {
    return 'update-required'
  }
  if (isFollowableRelayedWslHost(relayed)) {
    return null
  }
  // Its machine dropped contact, which says nothing yet of the host.
  return isLoadableRelayedWslHost(relayed) && !relayed.idle ? 'connecting' : 'disconnected'
}

/** Every machine's whole-computer CPU and memory; opening one shows its workspaces instead. */
export function ResourceMachines({
  active,
  shownHostId,
  followedHostId,
  followedLabel,
  focusShown,
  onOpenMachine
}: {
  /** Whether the Resources tab is on screen; nothing is read otherwise. */
  active: boolean
  shownHostId: ExecutionHostId | null
  /** The active workspace's machine; null while its owner is unproven. */
  followedHostId: ExecutionHostId | null
  followedLabel: string | null
  /** Focus returns to the machine just left. */
  focusShown: boolean
  onOpenMachine: () => void
}): React.JSX.Element {
  const t = useTranslate()
  // A row that a search brings back must not take focus from the search box.
  const [searched, setSearched] = useState(false)
  const paired = useMachineLabels()
  const followed = parseExecutionHostId(followedHostId)
  // A paired machine's own WSL host is reached through it and is in no server list.
  const machines: MachineLabel[] =
    followed?.kind === 'runtime' && !paired.some(({ hostId }) => hostId === followed.id)
      ? [
          ...paired,
          {
            hostId: followed.id,
            environmentId: followed.environmentId,
            label: followedLabel ?? followed.environmentId
          }
        ]
      : paired
  // Only drawn rows are asked for their load, so the cap bounds the requests too.
  const rows = useBoundedHostRows(
    machines.map((machine) => ({ ...machine, id: machine.hostId })),
    new Set<string>([LOCAL_EXECUTION_HOST_ID, shownHostId ?? LOCAL_EXECUTION_HOST_ID])
  )
  return (
    <>
      {rows.searchable && (
        <HostListSearchField
          value={rows.query}
          onChange={(query) => {
            setSearched(true)
            rows.setQuery(query)
          }}
        />
      )}
      <div
        className={cn(
          RESOURCE_LIST_CLS,
          'min-h-0',
          rows.searchable ? 'h-[33rem]' : 'max-h-[33rem]'
        )}
      >
        {rows.shown.length === 0 && (
          <p className="px-2 py-3 text-xs text-muted-foreground">{noHostsMatchLabel(t)}</p>
        )}
        {rows.shown.map((machine) => (
          <MachineRow
            key={machine.hostId}
            machine={machine}
            active={active}
            autoFocus={focusShown && !searched && machine.hostId === shownHostId}
            onOpen={() => {
              // Opening the active workspace's machine keeps following it instead of pinning it.
              appStoreActions.setUsageMachine(
                machine.hostId === followedHostId ? null : machine.hostId
              )
              onOpenMachine()
            }}
          />
        ))}
      </div>
      <HostListOverflowNote hiddenCount={rows.hiddenCount} />
    </>
  )
}

/** Names the opened machine and leads back to the list. */
export function OpenedMachineBar({
  label,
  autoFocus,
  onBack
}: {
  label: string
  autoFocus: boolean
  onBack: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border px-2 text-xs">
      <Button variant="ghost-muted" size="xs" autoFocus={autoFocus} onClick={onBack}>
        <ChevronLeft className="size-3" aria-hidden />
        {t('auto.components.settings.NotificationHostToggles.machines', 'Machines')}
      </Button>
      <span className="text-muted-foreground" aria-hidden>
        /
      </span>
      <span className="min-w-0 truncate px-1 font-medium" title={label}>
        {label}
      </span>
    </div>
  )
}

function MachineRow({
  machine,
  active,
  autoFocus,
  onOpen
}: {
  machine: MachineLabel
  active: boolean
  autoFocus: boolean
  onOpen: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { hostId, environmentId, label } = machine
  const remoteConnection = useRuntimeHostStatusSelector(environmentId, connectionOf)
  const relayedConnection = useSyncExternalStore(subscribeRelayedWslHosts, () =>
    relayedConnectionOf(machine)
  )
  const connection = environmentId === null ? 'connected' : (relayedConnection ?? remoteConnection)
  // Only a connected machine is asked: a read must never dial or wake one.
  const load = useMachineLoad(environmentId, active && connection === 'connected')
  const problem =
    connection === 'disconnected'
      ? t('bots.offline', 'Offline')
      : connection === 'connecting'
        ? t('runtime.health.connecting', 'Connecting')
        : connection === 'update-required' || load?.status === 'update-required'
          ? t('auto.components.settings.serverList.needsUpdate', 'Needs update')
          : load?.status === 'not-responding'
            ? t('auto.components.settings.serverList.unreachable', 'Unreachable')
            : null
  const sample = load?.status === 'sampled' ? load : null
  const Icon = environmentId === null ? Laptop : Server
  return (
    <button
      type="button"
      data-machine-row={hostId}
      autoFocus={autoFocus}
      onClick={onOpen}
      className="flex w-full min-w-0 items-center gap-2.5 rounded-md px-2 py-2.5 text-left text-xs transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
    >
      <Icon className="size-3.5 shrink-0 self-start text-muted-foreground" aria-hidden />
      <span className="flex min-w-0 flex-1 flex-col gap-1.5">
        <span className="flex min-w-0 items-baseline gap-2">
          <span
            className={cn(
              'min-w-0 flex-1 truncate font-medium',
              problem && 'text-muted-foreground'
            )}
            title={label}
          >
            {label}
          </span>
          {problem && <span className="shrink-0 text-2xs text-muted-foreground">{problem}</span>}
        </span>
        {!problem && (
          <span className="grid grid-cols-[2fr_3fr] gap-5">
            <Meter
              name={t('auto.components.status.bar.ResourceUsageStatusSegment.298f4be7f2', 'CPU')}
              percent={sample?.cpuPercent ?? null}
            />
            <Meter
              name={t('resourceManager.memory', 'Memory')}
              percent={
                sample && sample.totalMemory > 0
                  ? (sample.usedMemory / sample.totalMemory) * 100
                  : null
              }
              value={
                sample
                  ? `${formatMemoryCompact(sample.usedMemory)} / ${formatMemoryCompact(sample.totalMemory, 'capacity')}`
                  : undefined
              }
            />
          </span>
        )}
      </span>
      <ChevronRight className="size-3 shrink-0 text-muted-foreground" aria-hidden />
    </button>
  )
}

function Meter({
  name,
  percent,
  value
}: {
  name: string
  percent: number | null
  value?: string
}): React.JSX.Element {
  const [text, fill] =
    percent !== null && percent >= CRITICAL_PERCENT
      ? ['text-destructive', 'bg-destructive']
      : percent !== null && percent >= STRAINED_PERCENT
        ? ['text-status-warning-text', 'bg-status-warning']
        : ['text-foreground', 'bg-foreground/45']
  return (
    <span className="flex min-w-0 flex-col gap-1 text-2xs tabular-nums">
      <span className="flex justify-between gap-2">
        <span className="text-muted-foreground">{name}</span>
        <span className={cn('truncate', percent === null ? 'text-muted-foreground' : text)}>
          {percent === null ? '—' : (value ?? `${Math.round(percent)}%`)}
        </span>
      </span>
      <span className="h-1 overflow-hidden rounded-sm bg-foreground/[0.08]" aria-hidden>
        <span className={cn('block h-full', fill)} style={{ width: `${percent ?? 0}%` }} />
      </span>
    </span>
  )
}
