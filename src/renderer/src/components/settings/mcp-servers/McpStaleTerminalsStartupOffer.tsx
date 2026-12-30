// Agent terminals that outlive their host's restart keep the relay address and token of its last
// run, so every server reached through it stops working. Once each host has started and taken its
// terminals back (Orca itself, or a new run of a remote host), offer the restart an edit offers.
import { useEffect } from 'react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { toast } from 'sonner'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { useRuntimeStatusByEnvironmentId } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { MCP_SERVERS_RUNTIME_CAPABILITY } from '#shared/mcp-servers/mcp-servers'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { ensureLocalRuntimeCapabilities } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import {
  onMcpServersChanged,
  onMcpStaleSessionsRestarted
} from '@/lib/mcp-servers-changed-window-event'
import { remoteRestartRuntimeId } from '../../native-chat-recovery/offers/native-chat-remote-restart-offer'

const MCP_STALE_TERMINALS_TOAST_PREFIX = 'mcp-stale-terminals:'

function mcpStaleTerminalsToastIdForHost(hostKey: string): string {
  return `${MCP_STALE_TERMINALS_TOAST_PREFIX}${hostKey}`
}

// A host that just started can refuse until it has taken its terminals back (orcad waits 10 s).
const RETRY_DELAYS_MS = [5_000, 15_000, 30_000] as const

/** What each host was last asked: once per host run, however often its status changes. A run that
 *  never answered is asked again only once the host's contact is regained. */
type Ask = {
  run: string
  contact: number
  unanswered: boolean
  shown: boolean
  revision: number
  menuCheck?: PromiseWithResolvers<boolean>
  target: RuntimeClientTarget
  hostName: string | null
}
const asks = new Map<string, Ask>()

function askOnce(
  hostKey: string,
  host: { run: string; contact: number },
  target: RuntimeClientTarget,
  hostName: string | null
): void {
  const previous = asks.get(hostKey)
  if (previous?.run === host.run && (!previous.unanswered || previous.contact === host.contact)) {
    return
  }
  const ask: Ask = { ...host, unanswered: false, shown: false, revision: 0, target, hostName }
  if (previous?.menuCheck) {
    ask.menuCheck = previous.menuCheck
    previous.menuCheck = undefined
  }
  asks.set(hostKey, ask)
  // A newer run of the host, or its removal, takes over.
  const current = () => asks.get(hostKey) === ask
  void (async () => {
    for (const delay of [0, ...RETRY_DELAYS_MS]) {
      if (delay > 0) {
        await new Promise((resolve) => setTimeout(resolve, delay))
      }
      if (!current()) {
        return
      }
      if ((await refreshOffer(hostKey, ask)) !== 'failed') {
        return
      }
    }
    ask.unanswered = true
  })()
}

async function refreshOffer(hostKey: string, ask: Ask): Promise<'shown' | 'none' | 'failed'> {
  const revision = ++ask.revision
  const current = () => asks.get(hostKey) === ask && ask.revision === revision
  const { showMcpStaleTerminalsToast } = await import('./mcp-server-change-toast')
  if (!current()) {
    return 'none'
  }
  const outcome = await showMcpStaleTerminalsToast(
    ask.target,
    ask.hostName,
    current,
    () => {
      ask.shown = false
      ask.revision++
      ask.menuCheck?.resolve(true)
      ask.menuCheck = undefined
    },
    async () => {
      if (!ask.shown || asks.get(hostKey) !== ask) {
        return false
      }
      // The latest read settles the menu, even if a background recheck overtook its own read.
      ask.menuCheck ??= Promise.withResolvers<boolean>()
      void refreshOffer(hostKey, ask)
      return ask.menuCheck.promise
    }
  )
  if (current()) {
    ask.menuCheck?.resolve(outcome !== 'failed')
    ask.menuCheck = undefined
    if (outcome !== 'failed') {
      ask.shown = outcome === 'shown'
    }
  }
  return outcome
}

function recheckHost(hostKey: string): void {
  const ask = asks.get(hostKey)
  if (ask?.shown) {
    void refreshOffer(hostKey, ask)
  }
}

export function McpStaleTerminalsStartupOffer(): null {
  // Restoration has adopted every terminal that outlived the restart by then.
  const localReady = useAppStoreFields(
    ['workspaceSessionReady', 'terminalStartupRestorationReady'],
    (state) => state.workspaceSessionReady && state.terminalStartupRestorationReady
  )
  const environments = useAppStoreKey('runtimeEnvironments')
  const statuses = useRuntimeStatusByEnvironmentId()
  useEffect(() => {
    // A paired web client's local host is its paired host, asked below as an environment.
    if (!localReady || isWebClientLocation()) {
      return
    }
    // A host too old for MCP servers has no such terminals: it isn't asked at all.
    void ensureLocalRuntimeCapabilities().then((capabilities) => {
      if (capabilities?.includes(MCP_SERVERS_RUNTIME_CAPABILITY)) {
        askOnce('local', { run: 'local', contact: 0 }, { kind: 'local' }, null)
      }
    })
    const recheck = (): void => recheckHost('local')
    const stopChanged = onMcpServersChanged(recheck, LOCAL_EXECUTION_HOST_ID)
    const stopRestarted = onMcpStaleSessionsRestarted(recheck, LOCAL_EXECUTION_HOST_ID)
    return () => {
      stopChanged()
      stopRestarted()
    }
  }, [localReady])
  useEffect(() => {
    const cleanups: (() => void)[] = []
    for (const environment of environments) {
      const target: RuntimeClientTarget = { kind: 'environment', environmentId: environment.id }
      const hostId = getRuntimeTargetHostId(target)
      const recheck = (): void => recheckHost(environment.id)
      cleanups.push(onMcpServersChanged(recheck, hostId))
      cleanups.push(onMcpStaleSessionsRestarted(recheck, hostId))
    }
    return () => {
      for (const cleanup of cleanups) {
        cleanup()
      }
    }
  }, [environments])
  useEffect(() => {
    const enrolled = new Set(environments.map((environment) => environment.id))
    for (const hostKey of asks.keys()) {
      if (hostKey !== 'local' && !enrolled.has(hostKey)) {
        asks.delete(hostKey)
        toast.dismiss(mcpStaleTerminalsToastIdForHost(hostKey))
      }
    }
    for (const environment of environments) {
      const target: RuntimeClientTarget = { kind: 'environment', environmentId: environment.id }
      const status = statuses.get(environment.id)
      const runtimeId = remoteRestartRuntimeId(status)
      if (runtimeId && status?.status?.capabilities?.includes(MCP_SERVERS_RUNTIME_CAPABILITY)) {
        askOnce(
          environment.id,
          { run: runtimeId, contact: status.hostContactEpoch ?? 0 },
          target,
          environment.name || environment.id
        )
      }
    }
  }, [environments, statuses])
  return null
}
