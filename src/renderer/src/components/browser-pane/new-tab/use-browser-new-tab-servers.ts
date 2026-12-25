import { useEffect, useEffectEvent, useMemo, useState } from 'react'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getWorkspacePortsByWorktreeId } from '@/lib/workspace-ports/workspace-port-groups'
import { workspacePortScanKeyForTarget } from '@/lib/workspace-ports/workspace-port-scan-requests'
import { refreshWorkspacePortScanForTarget } from '@/lib/workspace-ports/workspace-port-scan-refresh'
import {
  probeWorkspacePortPageForTarget,
  runWorkspacePortScanForTarget as scan
} from '@/lib/workspace-ports/workspace-port-scan-client'
import { createCoalescingKeyedRunner } from '../../../../../shared/concurrency/coalescing-keyed-runner'
import { PrioritySemaphore } from '../../../../../shared/concurrency/priority-semaphore'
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
  return `${workspacePortScanKeyForTarget(target)}|${port.connectHost}|${port.port}|${port.pid ?? ''}|${port.id}|${port.socketId ?? ''}`
}

function listenerPid(port: WorkspacePort): number | undefined {
  if (port.pid !== undefined && Number.isSafeInteger(port.pid) && port.pid > 0) {
    return port.pid
  }
  const prefix = `${port.bindHost}:${port.port}:`
  if (!port.id.startsWith(prefix)) {
    return undefined
  }
  const suffix = port.id.slice(prefix.length)
  if (!/^[1-9]\d*$/.test(suffix)) {
    return undefined
  }
  const parsed = Number.parseInt(suffix, 10)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined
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
    } else {
      break
    }
  }
  const cached = probeCache.get(key)
  if (cached) {
    return cached.result
  }
  const advertisedHttps = port.kind === 'workspace' && port.advertisedUrl?.startsWith('https:')
  const expectedPid = listenerPid(port)
  const result = probeWorkspacePortPageForTarget(target, {
    host: port.connectHost,
    port: port.port,
    protocol: advertisedHttps || port.protocol === 'https' ? 'https' : 'http',
    ...(expectedPid !== undefined ? { expectedPid } : {}),
    ...(port.socketId ? { expectedSocketId: port.socketId } : {})
  }).catch((): WorkspacePortPageProbeResult => ({ kind: 'not-page' }))
  probeCache.set(key, { probedAt: now, result })
  return result
}

type Result = WorkspacePortPageProbeResult | null
type Listener = (pages: ReadonlyMap<string, Result>, interim?: boolean) => void
type Job = { port: WorkspacePort; listeners: Set<Listener>; previous?: Result }
type Jobs = Map<string, Job>
type Queue = { jobs: Jobs; slots: PrioritySemaphore }
const queues = new Map<string, Queue>()
const scans = createCoalescingKeyedRunner<Awaited<ReturnType<typeof scan>>>()
const unnamed = { kind: 'page', title: null, faviconDataUrl: null } as const

async function probeServers(target: RuntimeClientTarget, queue: Queue, added: Jobs): Promise<void> {
  const host = workspacePortScanKeyForTarget(target)
  const publish = (pages: ReadonlyMap<string, Result>): void => {
    const listeners = new Set<Listener>()
    for (const key of pages.keys()) {
      queue.jobs.get(key)?.listeners.forEach((update) => listeners.add(update))
      queue.jobs.delete(key)
    }
    listeners.forEach((update) => update(pages))
  }
  let pending = new Map<string, Result>()
  const checks: Promise<void>[] = []
  let timer: ReturnType<typeof setTimeout> | undefined
  const verify = async (batch: Map<string, Result>) => {
    // Keep unverified metadata hidden. Another process can take a queued port or icon connection.
    const seen = [...batch.keys()].some((key) => added.get(key)?.listeners.size)
      ? await scans(host, host, () => scan(target, undefined, 'visible', true)).catch(() => null)
      : null
    const ports = seen && !seen.skipped && !seen.unavailableReason ? seen.ports : null
    const current = new Map(ports?.map((p) => [p.id, p]))
    const unknown = new Set(ports?.filter((p) => p.id.endsWith(':unknown')).map((p) => p.port))
    for (const key of batch.keys()) {
      const job = added.get(key)
      const port = job && current.get(job.port.id)
      if (!port || probeKey(target, port) !== key) {
        probeCache.delete(key)
        const uncertain = !ports || unknown.has(job?.port.port ?? 0) || (port && !port.socketId)
        batch.set(key, uncertain ? (job?.previous ?? batch.get(key) ?? null) : { kind: 'not-page' })
      }
    }
    publish(batch)
  }
  const checkPending = (): void => {
    timer = undefined
    checks.push(verify(pending))
    pending = new Map()
  }
  await Promise.all(
    Array.from(added, async ([key, job]) => {
      const permit = queue.slots.acquire(0)
      const deferred = queue.slots.pendingCount > 0
      const release = await permit
      try {
        if (!job.listeners.size) {
          queue.jobs.delete(key)
          return
        }
        const prior = probeCache.get(key)
        const result = await probePortPage(target, job.port)
        const old = job.previous
        const fresh = !prior || prior !== probeCache.get(key)
        const page = result?.kind === 'page'
        if (fresh && (!job.listeners.size || (page && result.metadataUnavailable))) {
          probeCache.delete(key)
        }
        // A socket id already separates a rebound listener's negative cache entry.
        const check = page
          ? (deferred || result.verifyListener) &&
            (old?.kind !== 'page' ||
              result.title !== old.title ||
              result.faviconDataUrl !== old.faviconDataUrl)
          : deferred && result && !job.port.socketId && old?.kind !== 'not-page'
        if (fresh && check && job.listeners.size) {
          pending.set(key, result)
          // Share scans and back off while slower siblings are still running.
          timer ??= setTimeout(checkPending, Math.min(2_000, 250 * 2 ** checks.length))
          if (page && old?.kind !== 'page') {
            job.previous = deferred ? unnamed : { ...unnamed, title: result.title }
            const interim = new Map([[key, job.previous]])
            job.listeners.forEach((update) => update(interim, true))
          }
        } else {
          publish(new Map([[key, result]]))
        }
      } finally {
        release()
      }
    })
  )
  clearTimeout(timer)
  await Promise.all([...checks, verify(pending)])
  if (!queue.jobs.size && queues.get(host) === queue) {
    queues.delete(host)
  }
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

  const previousProbe = useEffectEvent((key: string) => probes.get(key))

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
    const host = workspacePortScanKeyForTarget(runtimeTarget)
    const queue: Queue = queues.get(host) ?? { jobs: new Map(), slots: new PrioritySemaphore(32) }
    const added = new Map<string, Job>()
    const current = new Set<string>()
    const update: Listener = (pages, interim) =>
      setProbes((previous) => {
        let next: Map<string, Result> | undefined
        for (const [key, result] of pages) {
          const old = previous.get(key)
          const partial = result?.kind === 'page' && result.metadataUnavailable && !result.title
          const keep = old?.kind === 'page' && (interim || result === unnamed || partial)
          if (current.has(key) && old !== result && !keep) {
            if (!next) {
              next = new Map(previous)
            }
            next.set(key, result)
          }
        }
        return next ?? previous
      })
    for (const port of ports) {
      const key = probeKey(runtimeTarget, port)
      current.add(key)
      let job = queue.jobs.get(key)
      if (!job) {
        job = { port, listeners: new Set(), previous: previousProbe(key) }
        queue.jobs.set(key, job)
        added.set(key, job)
      }
      job.listeners.add(update)
    }
    setProbes((previous) => {
      const kept = new Map([...previous].filter(([key]) => current.has(key)))
      return kept.size === previous.size ? previous : kept
    })
    if (added.size) {
      queues.set(host, queue)
      void probeServers(runtimeTarget, queue, added)
    }
    return () => {
      queue.jobs.forEach((job) => job.listeners.delete(update))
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
