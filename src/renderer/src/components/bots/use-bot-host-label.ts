import { useMemo, useSyncExternalStore } from 'react'
import { useShallow } from '@/store/shallow'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHostConnectorStatus } from '@/lib/bot-catalog'
import { serverSignInCommand } from '../../../../shared/bots/paired-web-sign-in-copy'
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
 * null for this computer's own bots, and in a paired web window, whose bots are all on its one server.
 */
export function useBotHostLabel(hostId: ExecutionHostId): string | null {
  const t = useTranslate()
  // Read so a share or relayed WSL host listed later relabels its bot.
  useSharedBotHostOf(hostId)
  const relayed = useSyncExternalStore(
    subscribeRelayedWslHosts,
    () => relayedWslHostOf(hostId),
    () => relayedWslHostOf(hostId)
  )
  return useAppStore((state) =>
    hostId === LOCAL_EXECUTION_HOST_ID || isPairedWebClientWindow()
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
      isPairedWebClientWindow()
        ? []
        : [...new Set(key.split('\n'))].filter(
            (hostId): hostId is ExecutionHostId =>
              hostId !== '' && hostId !== LOCAL_EXECUTION_HOST_ID
          ),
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

/** The command that signs a paired web window's own server in, by why Orca Cloud waits on it. */
export function usePairedWebSignInCommand(): string {
  return serverSignInCommand(useBotHostConnectorStatus(LOCAL_EXECUTION_HOST_ID))
}

/** The one server a paired web window is signed into; null on the desktop. */
export function usePairedWebServerLabel(): string | null {
  const label = useBotComputerLabel(LOCAL_EXECUTION_HOST_ID)
  return label?.trim() || null
}
