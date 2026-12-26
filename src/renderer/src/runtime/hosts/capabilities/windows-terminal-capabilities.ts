import { useEffect, useMemo, useRef, useState } from 'react'
import { startWindowsTerminalCapabilityReprobe } from './windows-terminal-capability-reprobe'
import { readWindowsTerminalCapabilities } from './windows-terminal-capability-read'
import { isWindowsTerminalCapabilityOwnerHeld } from './windows-terminal-capability-holds'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

export type WindowsTerminalCapabilities = {
  wslAvailable: boolean
  wslDistros: string[]
  pwshAvailable: boolean
  gitBashAvailable: boolean
  hostPlatform: NodeJS.Platform | null
  isLoading: boolean
}

const UNAVAILABLE_CAPABILITIES: WindowsTerminalCapabilities = {
  wslAvailable: false,
  wslDistros: [],
  pwshAvailable: false,
  gitBashAvailable: false,
  hostPlatform: null,
  isLoading: false
}

const CAPABILITY_CACHE_TTL_MS = 30_000
const CAPABILITY_OWNER_CACHE_MAX = 32
const cachedCapabilitiesByOwnerKey = new Map<
  string,
  { capabilities: WindowsTerminalCapabilities; loadedAt: number }
>()
const pendingCapabilitiesByOwnerKey = new Map<string, Promise<WindowsTerminalCapabilities>>()
let nextCapabilityRequestId = 0
const latestCapabilityRequestIdByOwnerKey = new Map<string, number>()
const subscribersByOwnerKey = new Map<
  string,
  Set<(capabilities: WindowsTerminalCapabilities) => void>
>()

type WindowsTerminalCapabilityHookState = {
  ownerKey: string
  capabilities: WindowsTerminalCapabilities
}

function resolveWindowsTerminalCapabilityCacheKey(args: {
  ownerKey?: string
  target?: RuntimeClientTarget
  sshConnectionId?: string | null
}): string {
  const explicitOwnerKey = args.ownerKey?.trim()
  if (explicitOwnerKey) {
    return explicitOwnerKey
  }
  const environmentId = args.target?.kind === 'environment' ? args.target.environmentId : null
  return getWindowsTerminalCapabilityOwnerKey(environmentId, args.sshConnectionId)
}

export function getWindowsTerminalCapabilityOwnerKey(
  activeRuntimeEnvironmentId?: string | null,
  sshConnectionId?: string | null
): string {
  // Shell availability belongs to hosts; runtime switches must not reuse previous-owner Git Bash/WSL answers.
  const connectionId = sshConnectionId?.trim()
  const environmentId = activeRuntimeEnvironmentId?.trim()
  if (connectionId && environmentId) {
    return `runtime:${environmentId}:ssh:${connectionId}`
  }
  if (connectionId) {
    return `ssh:${connectionId}`
  }
  return environmentId ? `runtime:${environmentId}` : 'local'
}

function publish(
  capabilities: WindowsTerminalCapabilities,
  ownerKey: string,
  loadedAt = Date.now()
): void {
  cachedCapabilitiesByOwnerKey.delete(ownerKey)
  cachedCapabilitiesByOwnerKey.set(ownerKey, { capabilities, loadedAt })
  trimCapabilityOwnerCaches()
  for (const subscriber of subscribersByOwnerKey.get(ownerKey) ?? []) {
    subscriber(capabilities)
  }
}

function pruneExpiredCapabilityOwners(now: number): void {
  for (const [ownerKey, cached] of cachedCapabilitiesByOwnerKey) {
    if (
      now - cached.loadedAt >= CAPABILITY_CACHE_TTL_MS &&
      !pendingCapabilitiesByOwnerKey.has(ownerKey) &&
      !subscribersByOwnerKey.has(ownerKey) &&
      !isWindowsTerminalCapabilityOwnerHeld(ownerKey)
    ) {
      cachedCapabilitiesByOwnerKey.delete(ownerKey)
      latestCapabilityRequestIdByOwnerKey.delete(ownerKey)
    }
  }
}

function trimCapabilityOwnerCaches(): void {
  // Owners still in use (a mounted subscriber or a released strip's hold) are never evicted, so the cache
  // exceeds this cap only by live owners, which are bounded by mounted and released strips.
  for (const ownerKey of cachedCapabilitiesByOwnerKey.keys()) {
    if (cachedCapabilitiesByOwnerKey.size <= CAPABILITY_OWNER_CACHE_MAX) {
      break
    }
    if (subscribersByOwnerKey.has(ownerKey) || isWindowsTerminalCapabilityOwnerHeld(ownerKey)) {
      continue
    }
    cachedCapabilitiesByOwnerKey.delete(ownerKey)
    if (!pendingCapabilitiesByOwnerKey.has(ownerKey) && !subscribersByOwnerKey.has(ownerKey)) {
      latestCapabilityRequestIdByOwnerKey.delete(ownerKey)
    }
  }
}

export function getCachedWindowsTerminalCapabilities(
  ownerKey = 'local'
): WindowsTerminalCapabilities {
  return cachedCapabilitiesByOwnerKey.get(ownerKey)?.capabilities ?? UNAVAILABLE_CAPABILITIES
}

export function getCachedWindowsTerminalCapabilitiesEntry(
  ownerKey = 'local'
): { capabilities: WindowsTerminalCapabilities; loadedAt: number } | null {
  return cachedCapabilitiesByOwnerKey.get(ownerKey) ?? null
}

export function hasCachedWindowsTerminalCapabilities(ownerKey = 'local'): boolean {
  return cachedCapabilitiesByOwnerKey.has(ownerKey)
}

export function loadWindowsTerminalCapabilities(
  options: {
    force?: boolean
    now?: number
    ownerKey?: string
    target?: RuntimeClientTarget
    sshConnectionId?: string | null
  } = {}
): Promise<WindowsTerminalCapabilities> {
  const now = options.now ?? Date.now()
  const sshConnectionId = options.sshConnectionId?.trim() || null
  const target = options.target ?? { kind: 'local' }
  const ownerKey = resolveWindowsTerminalCapabilityCacheKey({
    ownerKey: options.ownerKey,
    target,
    sshConnectionId
  })
  pruneExpiredCapabilityOwners(now)
  const pendingCapabilities = pendingCapabilitiesByOwnerKey.get(ownerKey)
  if (pendingCapabilities && !options.force) {
    return pendingCapabilities
  }
  const cached = cachedCapabilitiesByOwnerKey.get(ownerKey)
  if (cached && !options.force && now - cached.loadedAt < CAPABILITY_CACHE_TTL_MS) {
    return Promise.resolve(cached.capabilities)
  }

  // Share one probe across Settings/status/web bars or shell choices can disagree.
  const requestId = ++nextCapabilityRequestId
  latestCapabilityRequestIdByOwnerKey.set(ownerKey, requestId)
  const finish = (capabilities: WindowsTerminalCapabilities) => {
    // Superseded reads must not return a cached success while the newer refresh is pending.
    if (requestId !== latestCapabilityRequestIdByOwnerKey.get(ownerKey)) {
      const latest = pendingCapabilitiesByOwnerKey.get(ownerKey)
      return latest ?? getCachedWindowsTerminalCapabilities(ownerKey)
    }
    pendingCapabilitiesByOwnerKey.delete(ownerKey)
    publish(capabilities, ownerKey, now)
    return capabilities
  }
  const request = readWindowsTerminalCapabilities(target, sshConnectionId, options.force)
    .then(finish)
    .catch(() => finish(UNAVAILABLE_CAPABILITIES))
  pendingCapabilitiesByOwnerKey.set(ownerKey, request)
  return request
}

function capabilitiesOnMount(ownerKey: string, refreshWsl: boolean): WindowsTerminalCapabilities {
  const cached = getCachedWindowsTerminalCapabilities(ownerKey)
  // A cached success must not enable a removed shell while Settings waits for the refresh.
  return refreshWsl && cached.wslAvailable
    ? { ...cached, wslAvailable: false, isLoading: true }
    : cached
}

export function selectWindowsTerminalCapabilitiesForOwner(
  state: WindowsTerminalCapabilityHookState,
  enabled: boolean,
  ownerKey: string,
  refreshWsl = false
): WindowsTerminalCapabilities {
  if (!enabled) {
    return UNAVAILABLE_CAPABILITIES
  }
  return state.ownerKey === ownerKey
    ? state.capabilities
    : capabilitiesOnMount(ownerKey, refreshWsl)
}

export function useWindowsTerminalCapabilities(
  enabled: boolean,
  forceRefreshOnMount = false,
  ownerKey?: string,
  target: RuntimeClientTarget = { kind: 'local' },
  sshConnectionId?: string | null,
  /** A strip remounting after its workspace released it; new mounts keep the cache TTL. */
  reuseCachedAnswerOnMount = false
): WindowsTerminalCapabilities {
  const targetKind = target.kind
  const targetEnvironmentId = target.kind === 'environment' ? target.environmentId : null
  const sshConnectionIdKey = sshConnectionId?.trim() || null
  const resolvedTarget: RuntimeClientTarget = useMemo(
    () =>
      targetKind === 'environment' && targetEnvironmentId
        ? { kind: 'environment', environmentId: targetEnvironmentId }
        : { kind: 'local' },
    [targetKind, targetEnvironmentId]
  )
  const resolvedOwnerKey = resolveWindowsTerminalCapabilityCacheKey({
    ownerKey,
    target: resolvedTarget,
    sshConnectionId: sshConnectionIdKey
  })
  // Reuse applies only to the owner the strip returned with; an owner change clears it for the strip's life.
  const returnedOwnerKeyRef = useRef(reuseCachedAnswerOnMount ? resolvedOwnerKey : null)
  const refreshWsl = forceRefreshOnMount && resolvedTarget.kind === 'local' && !sshConnectionIdKey
  const [state, setState] = useState(() => ({
    ownerKey: resolvedOwnerKey,
    capabilities: capabilitiesOnMount(resolvedOwnerKey, refreshWsl)
  }))

  useEffect(() => {
    if (!enabled) {
      setState({ ownerKey: resolvedOwnerKey, capabilities: UNAVAILABLE_CAPABILITIES })
      return
    }
    let cancelled = false
    const cached = capabilitiesOnMount(resolvedOwnerKey, refreshWsl)
    const hasOwnerCache = cachedCapabilitiesByOwnerKey.has(resolvedOwnerKey)
    setState({
      ownerKey: resolvedOwnerKey,
      capabilities: hasOwnerCache ? cached : { ...cached, isLoading: true }
    })
    const setCapabilities = (capabilities: WindowsTerminalCapabilities): void => {
      setState({ ownerKey: resolvedOwnerKey, capabilities })
    }
    const subscribers = subscribersByOwnerKey.get(resolvedOwnerKey) ?? new Set()
    subscribers.add(setCapabilities)
    subscribersByOwnerKey.set(resolvedOwnerKey, subscribers)
    const reprobe: { stop: (() => void) | null } = { stop: null }
    const isLocalOwner = resolvedTarget.kind === 'local' && !sshConnectionIdKey
    // On main a released strip stayed mounted and never re-probed; returning reads the shared answer the same way.
    // A failed probe's placeholder isn't an answer, so it still reloads (remote owners have no re-probe runner).
    if (returnedOwnerKeyRef.current !== resolvedOwnerKey) {
      returnedOwnerKeyRef.current = null
    }
    const reuseCachedAnswer =
      returnedOwnerKeyRef.current !== null &&
      !forceRefreshOnMount &&
      hasOwnerCache &&
      cached !== UNAVAILABLE_CAPABILITIES
    const mountLoad = reuseCachedAnswer
      ? Promise.resolve(cached)
      : loadWindowsTerminalCapabilities({
          force: forceRefreshOnMount,
          ownerKey: resolvedOwnerKey,
          target: resolvedTarget,
          sshConnectionId: sshConnectionIdKey
        })
    void mountLoad.then((nextCapabilities) => {
      if (cancelled) {
        return
      }
      setState({ ownerKey: resolvedOwnerKey, capabilities: nextCapabilities })
      // Why: each re-probe spawns wsl.exe/pwsh.exe, so local consumers share a bounded backoff.
      if (isLocalOwner) {
        reprobe.stop = startWindowsTerminalCapabilityReprobe({
          ownerKey: resolvedOwnerKey,
          readCached: () => getCachedWindowsTerminalCapabilities(resolvedOwnerKey),
          probe: () =>
            loadWindowsTerminalCapabilities({
              ownerKey: resolvedOwnerKey,
              target: resolvedTarget,
              sshConnectionId: sshConnectionIdKey
            })
        })
      }
    })

    return () => {
      cancelled = true
      reprobe.stop?.()
      const currentSubscribers = subscribersByOwnerKey.get(resolvedOwnerKey)
      currentSubscribers?.delete(setCapabilities)
      if (currentSubscribers?.size === 0) {
        subscribersByOwnerKey.delete(resolvedOwnerKey)
      }
    }
  }, [
    enabled,
    forceRefreshOnMount,
    refreshWsl,
    resolvedOwnerKey,
    resolvedTarget,
    sshConnectionIdKey,
    reuseCachedAnswerOnMount
  ])

  return selectWindowsTerminalCapabilitiesForOwner(state, enabled, resolvedOwnerKey, refreshWsl)
}

export function isWindowsTerminalCapabilityHost(args: {
  isWindowsRenderer: boolean
  isWebClient: boolean
  target: RuntimeClientTarget
  hostPlatform: NodeJS.Platform | null
}): boolean {
  return (
    args.hostPlatform === 'win32' ||
    (!args.isWebClient && args.target.kind === 'local' && args.isWindowsRenderer)
  )
}

export function useLocalWindowsTerminalCapabilities(
  enabled: boolean,
  forceRefreshOnMount = false,
  ownerKey = 'local'
): WindowsTerminalCapabilities {
  // Why: desktop-owned defaults must not follow the active remote environment.
  return useWindowsTerminalCapabilities(enabled, forceRefreshOnMount, ownerKey, { kind: 'local' })
}
