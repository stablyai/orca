import { useEffect, useEffectEvent, useMemo, useState } from 'react'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getWorkspacePortsByWorktreeId } from '@/lib/workspace-ports/workspace-port-groups'
import { workspacePortScanKeyForTarget } from '@/lib/workspace-ports/workspace-port-scan-requests'
import { refreshWorkspacePortScanForTarget } from '@/lib/workspace-ports/workspace-port-scan-refresh'
import {
  probeWorkspacePortPageForTarget,
  runWorkspacePortScanForTarget as scanPorts
} from '@/lib/workspace-ports/workspace-port-scan-client'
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
const PROBE_LIMIT = 32
const probeCache = new Map<
  string,
  { probedAt: number; result: Promise<WorkspacePortPageProbeResult | null> }
>()

function probeKey(target: RuntimeClientTarget, port: WorkspacePort): string {
  return `${workspacePortScanKeyForTarget(target)}|${port.connectHost}|${port.port}|${port.pid ?? ''}|${port.id}`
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
  const result = probeWorkspacePortPageForTarget(target, {
    host: port.connectHost,
    port: port.port,
    protocol: advertisedHttps || port.protocol === 'https' ? 'https' : 'http'
  }).catch((): WorkspacePortPageProbeResult => ({ kind: 'not-page' }))
  probeCache.set(key, { probedAt: now, result })
  return result
}

type Result = WorkspacePortPageProbeResult | null
type Listener = (pages: ReadonlyMap<string, Result>) => void
type Job = { port: WorkspacePort; listeners: Set<Listener>; previous?: Result }
type Queue = { jobs: Map<string, Job>; slots: PrioritySemaphore }
const queues = new Map<string, Queue>()
const unnamed = { kind: 'page', title: null, faviconDataUrl: null } as const

async function probeServers(
  target: RuntimeClientTarget,
  queue: Queue,
  added: Map<string, Job>
): Promise<void> {
  const publish = (pages: ReadonlyMap<string, Result>): void => {
    const listeners = new Set<Listener>()
    for (const key of pages.keys()) {
      queue.jobs.get(key)?.listeners.forEach((update) => listeners.add(update))
      queue.jobs.delete(key)
    }
    listeners.forEach((update) => update(pages))
  }
  let pending = new Map<string, Result>()
  let early: Promise<void> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const verify = async () => {
    const batch = pending
    pending = new Map()
    // Another process can take over a queued port or the icon's second connection.
    const scan = [...batch.keys()].some((key) => added.get(key)?.listeners.size)
      ? await scanPorts(target, undefined, 'visible', true).catch(() => null)
      : null
    const ports = scan && !scan.skipped && !scan.unavailableReason ? scan.ports : null
    const current = new Set(ports?.map((port) => probeKey(target, port)))
    const unknown = new Set(ports?.filter((p) => p.id.endsWith(':unknown')).map((p) => p.port))
    for (const key of batch.keys()) {
      if (!current.has(key)) {
        probeCache.delete(key)
        const job = added.get(key)
        const uncertain = !ports || unknown.has(job?.port.port ?? 0)
        batch.set(key, uncertain ? (job?.previous ?? unnamed) : { kind: 'not-page' })
      }
    }
    publish(batch)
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
        const reused = prior && prior === probeCache.get(key)
        if (result?.kind === 'page' && (result.metadataUnavailable || !job.listeners.size)) {
          probeCache.delete(key)
        }
        const needsCheck = !reused && job.listeners.size > 0 && result?.kind === 'page'
        if (
          needsCheck &&
          (deferred || result.verifyListener) &&
          (old?.kind !== 'page' ||
            result.title !== old.title ||
            result.faviconDataUrl !== old.faviconDataUrl)
        ) {
          pending.set(key, result)
          // Give fast pages one shared verification while a slow sibling is still running.
          timer ??= setTimeout(() => {
            early = verify()
          }, 250)
          if (old?.kind !== 'page') {
            job.previous = deferred ? unnamed : { ...unnamed, title: result.title }
            const page = new Map([[key, job.previous]])
            job.listeners.forEach((update) => update(page))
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
  await Promise.all([early, verify()])
  const host = workspacePortScanKeyForTarget(target)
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
    const queue = queues.get(host) ?? {
      jobs: new Map<string, Job>(),
      slots: new PrioritySemaphore(PROBE_LIMIT)
    }
    const added = new Map<string, Job>()
    const current = new Set<string>()
    const update: Listener = (pages) =>
      setProbes((previous) => {
        let next: Map<string, Result> | undefined
        for (const [key, result] of pages) {
          if (current.has(key) && previous.get(key) !== result) {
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
