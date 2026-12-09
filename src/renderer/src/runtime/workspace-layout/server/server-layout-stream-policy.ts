// Capability-based mode selection and ownership subscription helpers for paired server layout streams.

import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  isRuntimeHostContactRevoked,
  lastVerifiedRuntimeStatus
} from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { MAIN_WINDOW_KEY } from '../../../../../shared/window-ownership/window-claims'
import {
  LAYOUT_EMPTY_GROUPS_CAPABILITY,
  LAYOUT_INTENTS_RUNTIME_CAPABILITY,
  LAYOUT_REMOTE_CLIENT_CAPABILITY
} from '../../../../../shared/workspace-layout/published-layout/layout-intents-capability'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-subscriptions'
import {
  currentWindowKey,
  getWindowOwnershipSnapshot,
  isCurrentTabWindowWorkspace,
  isWorkspaceOwnedByThisWindow,
  subscribeWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import {
  isDisconnectedRuntimeHostState,
  runtimeHostConnectionStateForEntry
} from '../../hosts/connections/runtime-host-connection-state'
import {
  setPureClientPartitionFrozen,
  setPureClientServerEnvironment
} from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { resyncMirroredServerWorkspace } from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspaces'
import { diffWindowOwnershipArrivals } from '../frames/workspace-layout-frame-drawn-workspaces'
import { createServerViewReport, type ServerViewReport } from './server-layout-view-report'
import type { ServerLayoutFrameTranslator } from './server-layout-frame-ids'
import type { ServerLayoutApplyRoute } from './server-layout-apply-routes'

export type WantedServerStream = {
  readonly identity: string
  readonly pureClient: boolean
}

export function isPureClientCapabilities(capabilities: readonly string[] | undefined): boolean {
  return Boolean(
    capabilities?.includes(LAYOUT_INTENTS_RUNTIME_CAPABILITY) &&
    capabilities.includes(LAYOUT_REMOTE_CLIENT_CAPABILITY)
  )
}

/** Determine which paired servers want a layout stream and whether each uses desktop main's pure-client fanout. */
export function resolveWantedServerStreams(
  environments: readonly PublicKnownRuntimeEnvironment[],
  statuses: RuntimeStatuses
): Map<string, WantedServerStream> {
  const wanted = new Map<string, WantedServerStream>()
  for (const environment of environments) {
    const entry = statuses.get(environment.id)
    const status = lastVerifiedRuntimeStatus(entry)
    const capabilities = status?.capabilities
    if (!capabilities?.includes(LAYOUT_INTENTS_RUNTIME_CAPABILITY)) {
      continue
    }
    const pairingRevision = environment.pairingRevision ?? environment.createdAt
    if (capabilities.includes(LAYOUT_REMOTE_CLIENT_CAPABILITY)) {
      // Pure-client servers keep desktop main's fanned-out stream alive across transient disconnects;
      // only explicit retirement, auth/protocol revocation, removal, or capability downgrade tears it down.
      if (!isRuntimeHostContactRevoked(entry)) {
        wanted.set(environment.id, {
          identity: `pure-client|${pairingRevision}`,
          pureClient: true
        })
      }
      continue
    }
    // COMPAT(paired-legacy-mirror): servers without layout.remoteClient.v1 use direct per-window layout streams + mirror fallback.
    if (!isDisconnectedRuntimeHostState(runtimeHostConnectionStateForEntry(entry))) {
      wanted.set(environment.id, {
        identity: `${status?.runtimeId ?? ''}|${pairingRevision}|${entry?.connectionGeneration ?? 0}`,
        pureClient: false
      })
    }
  }
  return wanted
}

/** Notify a pure-client paired server stream whenever desktop window ownership changes for this server's workspaces. */
export function watchPairedServerOwnershipChanges(
  environmentId: string,
  onChanged: () => void
): () => void {
  const targetHostId = toRuntimeExecutionHostId(environmentId)
  let prev = getWindowOwnershipSnapshot()
  return subscribeWindowOwnershipSnapshot(() => {
    const next = getWindowOwnershipSnapshot()
    if (next === prev) {
      return
    }
    const { arrived, departed } = diffWindowOwnershipArrivals(
      prev,
      next,
      currentWindowKey(),
      (hostId) => hostId === targetHostId
    )
    const splitChanged = prev.splitByWorkspace !== next.splitByWorkspace
    prev = next
    if (arrived.length > 0 || departed.length > 0 || splitChanged) {
      onChanged()
    }
  })
}

export function createPairedServerViewReport(
  environmentId: string,
  translator: Pick<ServerLayoutFrameTranslator, 'serverTabId' | 'serverLayout'>,
  pureClient: boolean
): ServerViewReport {
  return createServerViewReport(environmentId, {
    serverTabId: translator.serverTabId,
    serverLayout: translator.serverLayout,
    ...(pureClient
      ? {
          viewId: currentWindowKey(),
          liveViewIds: () => [
            ...new Set([
              MAIN_WINDOW_KEY,
              currentWindowKey(),
              ...getWindowOwnershipSnapshot().claims.map((entry) => entry.windowKey)
            ])
          ]
        }
      : {})
  })
}

export function syncPureClientMirrorGate(
  environmentId: string,
  pureClient: boolean,
  active: boolean
): void {
  if (!pureClient) {
    return
  }
  if (!active) {
    setPureClientServerEnvironment(environmentId, null)
    return
  }
  const hostId = toRuntimeExecutionHostId(environmentId)
  setPureClientServerEnvironment(
    environmentId,
    (worktreeId) =>
      !isWorkspaceOwnedByThisWindow(worktreeId, hostId) &&
      !isCurrentTabWindowWorkspace(worktreeId, hostId)
  )
}

export function syncPureClientPartitionFreeze(
  environmentId: string,
  frozen: boolean,
  notifyMain = true
): void {
  setPureClientPartitionFrozen(environmentId, frozen)
  if (notifyMain) {
    void window.api?.session?.setPureClientFrozen?.(environmentId, frozen)?.catch?.(() => {})
  }
}

export function createServerLayoutApplyRoute(options: {
  readonly environmentId: string
  readonly worktreeId: string
  readonly translator: Pick<
    ServerLayoutFrameTranslator,
    'serverTabId' | 'desktopTabId' | 'serverLayout'
  >
  readonly redraw: () => void
  readonly capabilities: readonly string[]
  readonly pureClient: boolean
}): ServerLayoutApplyRoute {
  const { environmentId, worktreeId, translator, redraw, capabilities, pureClient } = options
  return {
    environmentId,
    serverTabId: (desktopTabId) => translator.serverTabId(worktreeId, desktopTabId),
    desktopTabId: (serverTabId) => translator.desktopTabId(worktreeId, serverTabId),
    redraw,
    holdsEmptyGroups: capabilities.includes(LAYOUT_EMPTY_GROUPS_CAPABILITY),
    supportsRemoteClient: pureClient,
    serverLayout: () => translator.serverLayout(worktreeId)
  }
}

export type ServerLayoutStreamHandle = {
  /** Hands the server's workspaces back to the mirror unless a replacement stream takes them. */
  close: (handBack: boolean) => void
  /** The workspaces the mirror leaves to this stream now. */
  gated: () => ReadonlySet<string>
}

export function createServerStreamReconciler(
  readStatuses: () => RuntimeStatuses,
  openStream: (
    environmentId: string,
    inherited: ReadonlySet<string>,
    pureClient: boolean,
    onRefused: () => void
  ) => ServerLayoutStreamHandle
): {
  reconcile: (
    environments: readonly PublicKnownRuntimeEnvironment[],
    statuses: RuntimeStatuses
  ) => void
  closeAll: () => void
} {
  const open = new Map<string, { identity: string; frames: ServerLayoutStreamHandle }>()
  const refusedRuntimeByEnv = new Map<string, string>()
  const runtimeIdOf = (statuses: RuntimeStatuses, environmentId: string): string =>
    lastVerifiedRuntimeStatus(statuses.get(environmentId))?.runtimeId ?? ''
  return {
    reconcile: (environments, statuses) => {
      for (const environment of environments) {
        const status = lastVerifiedRuntimeStatus(statuses.get(environment.id))
        if (status && !status.capabilities?.includes(LAYOUT_REMOTE_CLIENT_CAPABILITY)) {
          // Verified downgrade/old server: lift pure-client freeze so legacy runtime:* resumes.
          setPureClientPartitionFrozen(environment.id, false)
        }
      }
      const wanted = resolveWantedServerStreams(environments, statuses)
      const replaced = new Map<string, ReadonlySet<string>>()
      for (const [environmentId, entry] of open) {
        const refusedId = refusedRuntimeByEnv.get(environmentId)
        const currentRuntimeId = runtimeIdOf(statuses, environmentId)
        // Reopen a refused stream once a new server runtimeId clears main's refusal memory (R2-2).
        const refusalCleared =
          refusedId !== undefined && currentRuntimeId !== '' && currentRuntimeId !== refusedId
        if (refusalCleared || wanted.get(environmentId)?.identity !== entry.identity) {
          refusedRuntimeByEnv.delete(environmentId)
          open.delete(environmentId)
          const replacing = wanted.has(environmentId)
          entry.frames.close(!replacing)
          if (replacing) {
            replaced.set(environmentId, entry.frames.gated())
          }
        }
      }
      for (const [environmentId, target] of wanted) {
        if (!open.has(environmentId)) {
          let entry: { identity: string; frames: ServerLayoutStreamHandle } | null = null
          const frames = openStream(
            environmentId,
            replaced.get(environmentId) ?? new Set(),
            target.pureClient,
            () => {
              if (entry === null || open.get(environmentId) === entry) {
                refusedRuntimeByEnv.set(environmentId, runtimeIdOf(readStatuses(), environmentId))
              }
            }
          )
          entry = { identity: target.identity, frames }
          open.set(environmentId, entry)
        }
      }
    },
    closeAll: () => {
      for (const { frames } of open.values()) {
        frames.close(true)
      }
      open.clear()
      refusedRuntimeByEnv.clear()
    }
  }
}

export function resyncReturnedServerWorkspaces(
  environmentId: string,
  returned: readonly string[]
): void {
  for (const key of returned) {
    // The frame tree stays until the fresh snapshot replaces it: never an empty tree between.
    resyncMirroredServerWorkspace(environmentId, key).catch((error: unknown) => {
      console.warn('[layout-owner] a server workspace could not return to the mirror:', error)
    })
  }
}
