import { useMemo, useSyncExternalStore } from 'react'
import { useShallow } from '@/store/shallow'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { useTranslate } from '@/i18n/use-translate'
import { recomputeOn } from '@/lib/recompute-on'
import { useSharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { parseRelayedWslHostEnvironmentId } from '../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import {
  relayedWslHostOf,
  relayedWslHostsSnapshot,
  subscribeRelayedWslHosts
} from '../../../../shared/remote-runtime/relay/relayed-wsl-hosts'

const subscribeToNothing = (): (() => void) => () => {}
const readNull = (): null => null

/**
 * The paired server a bot runs on, by its name in Settings, or the computer of whoever shared it;
 * null for this computer's own bots, and in a paired web window for its own primary server's bots
 * (relayed paired servers' bots still show their server name).
 */
export function useBotHostLabel(hostId: ExecutionHostId): string | null {
  const t = useTranslate()
  // Read so a share or relayed host listed later relabels its bot.
  useSharedBotHostOf(hostId)
  const relayed = useSyncExternalStore(
    subscribeRelayedWslHosts,
    () => relayedWslHostOf(hostId),
    () => relayedWslHostOf(hostId)
  )
  return useAppStore((state) =>
    hostId === LOCAL_EXECUTION_HOST_ID || (isPairedWebClientWindow() && relayed === null)
      ? null
      : recomputeOn([relayed], () => selectExecutionHostDisplayLabel(state, hostId, { t }))
  )
}

/**
 * The computer a bot runs on, by name; null only when that is this computer. A paired web window's
 * own bots run on its one server, so they take its name.
 */
export function selectBotComputerLabel(state: AppState, hostId: ExecutionHostId): string | null {
  if (hostId !== LOCAL_EXECUTION_HOST_ID) {
    return selectExecutionHostDisplayLabel(state, hostId)
  }
  if (!isPairedWebClientWindow()) {
    return null
  }
  const server = state.runtimeEnvironments?.length === 1 ? state.runtimeEnvironments[0] : null
  return server ? selectExecutionHostDisplayLabel(state, toRuntimeExecutionHostId(server.id)) : null
}

/** {@link selectBotComputerLabel} for `hostId`. */
export function useBotComputerLabel(hostId: ExecutionHostId): string | null {
  return useAppStore((state) => selectBotComputerLabel(state, hostId))
}

const NO_LABELS: ReadonlyMap<ExecutionHostId, string> = new Map()

/**
 * useBotHostLabel for a list: one store selector for the distinct paired servers, so a picker's
 * rows take their label as a prop instead of each subscribing. Hosts with no label are absent.
 */
export function useBotHostLabels(
  hostIds: readonly ExecutionHostId[]
): ReadonlyMap<ExecutionHostId, string> {
  const key = hostIds.join('\n')
  const remote = useMemo(
    () =>
      [...new Set(key.split('\n'))].filter((hostId): hostId is ExecutionHostId => {
        if (hostId === '' || hostId === LOCAL_EXECUTION_HOST_ID) {
          return false
        }
        if (!isPairedWebClientWindow()) {
          return true
        }
        const parsed = parseExecutionHostId(hostId)
        return (
          parsed?.kind === 'runtime' &&
          parseRelayedWslHostEnvironmentId(parsed.environmentId) !== null
        )
      }),
    [key]
  )
  const hasRelayed = useMemo(
    () =>
      remote.some((hostId) => {
        const parsed = parseExecutionHostId(hostId)
        return (
          parsed?.kind === 'runtime' &&
          parseRelayedWslHostEnvironmentId(parsed.environmentId) !== null
        )
      }),
    [remote]
  )
  const relayed = useSyncExternalStore(
    hasRelayed ? subscribeRelayedWslHosts : subscribeToNothing,
    hasRelayed ? relayedWslHostsSnapshot : readNull,
    hasRelayed ? relayedWslHostsSnapshot : readNull
  )
  const labels = useAppStore(
    useShallow((state) =>
      recomputeOn([relayed], () =>
        remote.map((hostId) => selectExecutionHostDisplayLabel(state, hostId))
      )
    )
  )
  return useMemo(
    () =>
      remote.length === 0
        ? NO_LABELS
        : new Map(remote.map((hostId, index) => [hostId, labels[index] ?? ''])),
    [remote, labels]
  )
}
