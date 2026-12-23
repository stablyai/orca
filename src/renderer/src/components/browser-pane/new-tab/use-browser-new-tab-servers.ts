import { useEffect, useMemo, useState } from 'react'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getWorkspacePortsByWorktreeId } from '@/lib/workspace-ports/workspace-port-groups'
import { workspacePortScanKeyForTarget } from '@/lib/workspace-ports/workspace-port-scan-requests'
import { refreshWorkspacePortScanForTarget } from '@/lib/workspace-ports/workspace-port-scan-refresh'
import { probeWorkspacePortPageForTarget } from '@/lib/workspace-ports/workspace-port-scan-client'
import { forEachWithConcurrency } from '../../../../../shared/concurrency/map-with-concurrency'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  WorkspacePort,
  WorkspacePortPageProbeResult
} from '../../../../../shared/workspace/ports/workspace-ports'
import { appStoreActions } from '@/store/actions'

export type BrowserNewTabServer = {
  port: WorkspacePort
  title: string | null
  faviconDataUrl: string | null
}

// Why a short cache: every new tab asks again, and a dev server's page rarely changes in seconds.
const PROBE_TTL_MS = 15_000
const probeCache = new Map<
  string,
  { probedAt: number; result: Promise<WorkspacePortPageProbeResult | null> }
>()

function probeKey(target: RuntimeClientTarget, port: WorkspacePort): string {
  return `${workspacePortScanKeyForTarget(target)}|${port.connectHost}|${port.port}|${port.pid ?? ''}`
}

// Why: GET / wedges the Android emulator's modem simulator, a qemu listener on [::1], at 100% CPU
// (#42748). qemu hostfwd binds IPv4 and stays probed. A prefix survives Linux's 15-char comm.
const QEMU_PROCESS_NAME = /^qemu-system-/i

function isAndroidEmulatorModemListener(port: WorkspacePort): boolean {
  return port.bindHost === '::1' && QEMU_PROCESS_NAME.test(port.processName ?? '')
}

function probePortPage(
  target: RuntimeClientTarget,
  port: WorkspacePort
): Promise<WorkspacePortPageProbeResult | null> {
  if (isAndroidEmulatorModemListener(port)) {
    return Promise.resolve(null)
  }
  const key = probeKey(target, port)
  const now = Date.now()
  // Why: a stopped server's key (its pid) is never asked for again, so nothing else drops its favicon.
  for (const [staleKey, entry] of probeCache) {
    if (now - entry.probedAt >= PROBE_TTL_MS) {
      probeCache.delete(staleKey)
    }
  }
  const cached = probeCache.get(key)
  if (cached) {
    return cached.result
  }
  const advertisedHttps = port.kind === 'workspace' && port.advertisedUrl?.startsWith('https:')
  const result = probeWorkspacePortPageForTarget(target, {
    host: port.connectHost,
    port: port.port,
    protocol: advertisedHttps || port.protocol === 'https' ? 'https' : 'http'
  }).catch((): WorkspacePortPageProbeResult => ({ kind: 'not-page' }))
  probeCache.set(key, { probedAt: now, result })
  void result.then((page) => {
    if (
      page?.kind === 'page' &&
      page.metadataUnavailable &&
      probeCache.get(key)?.result === result
    ) {
      probeCache.delete(key)
    }
  })
  return result
}

export type BrowserNewTabServers = {
  own: BrowserNewTabServer[]
  /** Other worktrees' servers on the same host, so this tab reaches them at the same address. */
  others: BrowserNewTabServer[]
}

export function useBrowserNewTabServers(
  worktreeId: string,
  runtimeTarget: RuntimeClientTarget | null
): BrowserNewTabServers {
  const hostScan = useAppStoreKey('workspacePortScansByKey', (workspacePortScansByKey) =>
    runtimeTarget ? workspacePortScansByKey[workspacePortScanKeyForTarget(runtimeTarget)] : null
  )
  const ports = useMemo(
    () => [...getWorkspacePortsByWorktreeId(hostScan).values()].flat(),
    [hostScan]
  )
  const replaceWorkspacePortScans = appStoreActions.replaceWorkspacePortScans
  const [probes, setProbes] = useState<ReadonlyMap<string, WorkspacePortPageProbeResult | null>>(
    () => new Map()
  )

  useEffect(() => {
    if (!runtimeTarget) {
      return
    }
    // Why: the background poll runs every 30s; a server started moments ago should be here now.
    const controller = new AbortController()
    void refreshWorkspacePortScanForTarget({
      runtimeTarget,
      signal: controller.signal,
      replaceWorkspacePortScans,
      getWorkspacePortScansByKey: () => useAppStore.getState().workspacePortScansByKey
    })
    return () => controller.abort()
  }, [runtimeTarget, replaceWorkspacePortScans])

  useEffect(() => {
    if (!runtimeTarget) {
      return
    }
    let cancelled = false
    // Leave room in the shared metadata worker for a second scan.
    void forEachWithConcurrency(ports, 32, async (port) => {
      if (cancelled) {
        return
      }
      const key = probeKey(runtimeTarget, port)
      const result = await probePortPage(runtimeTarget, port)
      if (!cancelled) {
        setProbes((previous) =>
          previous.get(key) === result ? previous : new Map(previous).set(key, result)
        )
      }
    })
    return () => {
      cancelled = true
    }
  }, [ports, runtimeTarget])

  const servers = runtimeTarget
    ? ports.flatMap((port): BrowserNewTabServer[] => {
        const probe = probes.get(probeKey(runtimeTarget, port))
        if (probe === undefined) {
          return []
        }
        if (probe === null) {
          // An older host or an unprobed listener cannot say; a URL its terminal printed is the
          // best evidence of a page.
          return port.kind === 'workspace' && port.advertisedUrl
            ? [{ port, title: null, faviconDataUrl: null }]
            : []
        }
        return probe.kind === 'page'
          ? [{ port, title: probe.title, faviconDataUrl: probe.faviconDataUrl }]
          : []
      })
    : []
  const ownedHere = (server: BrowserNewTabServer): boolean =>
    server.port.kind === 'workspace' && server.port.owner.worktreeId === worktreeId
  return {
    own: servers.filter(ownedHere),
    others: servers.filter((server) => !ownedHere(server))
  }
}
