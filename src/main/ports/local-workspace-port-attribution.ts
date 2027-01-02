import path from 'node:path'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { WorkspacePortPathIndex } from './workspace-port-path-index'
import type {
  WorkspacePort,
  WorkspacePortOwner,
  WorkspacePortProbe
} from '#shared/workspace/ports/workspace-ports'
import type { CachedAdvertisedUrl } from './advertised-url-cache-update'
import type { AdvertisedUrlWatcher } from './advertised-url-watcher'
import { connectHostForBindHost } from './local-workspace-port-address'
import type {
  NormalizedWorkspacePortProbe,
  RawListeningPort
} from './local-workspace-port-scan-state'
import type { WorkspacePortProbeSnapshot } from './workspace-port-probe-cache'
import {
  refreshMissingTrackedWorktreeAliasesWithRealpath,
  resolveCachedWorkspacePortProbesWithRealpath,
  resolveWorkspacePortProbesWithRealpath
} from './workspace-port-probe-realpath'

const HTTP_PORTS = new Set([80, 3000, 3001, 4200, 5000, 5173, 5174, 8000, 8080, 8888])
const HTTPS_PORTS = new Set([443, 8443])

export function attributePortToWorkspace(
  port: Pick<RawListeningPort, 'cwd' | 'commandLine' | 'processName' | 'terminalWorktreeId'>,
  worktrees: WorkspacePortProbe[]
): WorkspacePortOwner | undefined {
  const index = new WorkspacePortPathIndex(normalizeWorkspacePortProbes(worktrees))
  return toOwner(attributePortToNormalizedWorkspaces(port, index))
}

export function normalizeWorkspacePortProbes(
  worktrees: readonly WorkspacePortProbe[]
): NormalizedWorkspacePortProbe[] {
  return worktrees.map((worktree) => ({
    worktree,
    normalizedPath: normalizeComparablePath(worktree.path)
  }))
}

export function resolveWorkspacePortProbes(
  worktrees: readonly WorkspacePortProbe[],
  requireFresh = false
): Promise<{ probes: NormalizedWorkspacePortProbe[]; complete: boolean }> {
  return resolveWorkspacePortProbesWithRealpath(
    worktrees,
    normalizeWorkspacePortProbes,
    normalizeComparablePath,
    requireFresh
  )
}

export function resolveCachedWorkspacePortProbes(
  snapshot: WorkspacePortProbeSnapshot,
  now = Date.now()
): Promise<{
  getIndex: () => WorkspacePortPathIndex
  worktreeIds: ReadonlySet<string>
  complete: boolean
  freshlyResolvedPaths: ReadonlySet<string>
}> {
  return resolveCachedWorkspacePortProbesWithRealpath(snapshot, normalizeComparablePath, now)
}

export function refreshMissingTrackedWorktreeAliases(
  snapshot: WorkspacePortProbeSnapshot,
  trackedWorktreeIds: Iterable<string>,
  attributedPorts: readonly AttributedListeningPort[],
  freshlyResolvedPaths: ReadonlySet<string>,
  now = Date.now(),
  timeoutMs?: number
): Promise<{ aliasChanged: boolean; complete: boolean }> {
  return refreshMissingTrackedWorktreeAliasesWithRealpath(
    snapshot,
    trackedWorktreeIds,
    attributedPorts,
    freshlyResolvedPaths,
    normalizeComparablePath,
    now,
    timeoutMs
  )
}

type WorkspacePortMatch = {
  probe: WorkspacePortProbe
  confidence: WorkspacePortOwner['confidence']
}

type PortAttributionCache = {
  commandMatches: Map<string, NormalizedWorkspacePortProbe | undefined>
  containerChecks: Map<string, Map<string, boolean>>
}

function cachedFindCommand(
  commandLine: string,
  index: WorkspacePortPathIndex,
  cache: Map<string, NormalizedWorkspacePortProbe | undefined>
): NormalizedWorkspacePortProbe | undefined {
  if (cache.has(commandLine)) {
    return cache.get(commandLine)
  }
  const match = index.findCommand(commandLine)
  cache.set(commandLine, match)
  return match
}

function cachedIsContainerProcess(
  port: Pick<RawListeningPort, 'processName' | 'commandLine'>,
  cache: Map<string, Map<string, boolean>>
): boolean {
  const processName = port.processName ?? ''
  const commandLine = port.commandLine ?? ''
  let byCommand = cache.get(processName)
  if (byCommand) {
    const cached = byCommand.get(commandLine)
    if (cached !== undefined) {
      return cached
    }
  } else {
    byCommand = new Map()
    cache.set(processName, byCommand)
  }
  const result = isContainerProcess(port)
  byCommand.set(commandLine, result)
  return result
}

export function attributePortToNormalizedWorkspaces(
  port: Pick<RawListeningPort, 'cwd' | 'commandLine' | 'processName' | 'terminalWorktreeId'>,
  index: WorkspacePortPathIndex,
  cache?: PortAttributionCache
): WorkspacePortMatch | undefined {
  const cwd = port.cwd ? normalizeComparablePath(port.cwd) : null

  const cwdMatch = cwd ? index.findCwd(cwd) : undefined
  if (cwdMatch) {
    return { probe: cwdMatch.worktree, confidence: 'cwd' }
  }

  if (port.commandLine) {
    const commandMatch = cache
      ? cachedFindCommand(port.commandLine, index, cache.commandMatches)
      : index.findCommand(port.commandLine)
    if (commandMatch) {
      return { probe: commandMatch.worktree, confidence: 'command' }
    }
  }

  // A container backend started from a terminal serves every workspace; Stop must not end it.
  if (
    port.terminalWorktreeId &&
    !(cache ? cachedIsContainerProcess(port, cache.containerChecks) : isContainerProcess(port))
  ) {
    const terminalMatch = index.findWorktreeId(port.terminalWorktreeId)
    if (terminalMatch) {
      return { probe: terminalMatch.worktree, confidence: 'command' }
    }
  }

  return undefined
}

type AttributedListeningPort = {
  port: RawListeningPort
  owner: WorkspacePortOwner | undefined
  probe?: WorkspacePortProbe
  isContainer?: boolean
}

export function attributePortsToWorkspaces(
  ports: readonly RawListeningPort[],
  worktrees: readonly NormalizedWorkspacePortProbe[],
  prebuiltIndex?: WorkspacePortPathIndex | (() => WorkspacePortPathIndex)
): AttributedListeningPort[] {
  let index: WorkspacePortPathIndex | undefined
  const getIndex = (): WorkspacePortPathIndex => {
    if (!index) {
      index =
        typeof prebuiltIndex === 'function'
          ? prebuiltIndex()
          : (prebuiltIndex ?? new WorkspacePortPathIndex(worktrees))
    }
    return index
  }
  const cache: PortAttributionCache = {
    commandMatches: new Map(),
    containerChecks: new Map()
  }
  return ports.map((port) => {
    const match =
      worktrees.length > 0 && (port.cwd || port.commandLine || port.terminalWorktreeId)
        ? attributePortToNormalizedWorkspaces(port, getIndex(), cache)
        : undefined
    const owner = toOwner(match)
    return {
      port,
      owner,
      probe: match?.probe,
      ...(owner ? {} : { isContainer: cachedIsContainerProcess(port, cache.containerChecks) })
    }
  })
}

// macOS lsof always says `node`; ps reports the title a service set. Clients refuse to stop a process named Electron.
function displayProcessName({ processName, commandLine }: RawListeningPort): string | undefined {
  return processName === 'node' &&
    commandLine !== 'Electron' &&
    /^[a-z\d][\w.-]{0,63}$/i.test(commandLine ?? '')
    ? commandLine
    : processName
}

export function enrichPort(
  { port, owner, probe, isContainer }: AttributedListeningPort,
  urlWatcher: Pick<AdvertisedUrlWatcher, 'lookup'> | undefined,
  mode: 'live' | 'metadata-skipped' | 'stale' = 'live'
): WorkspacePort {
  const base = {
    id: `${port.host}:${port.port}:${port.pid ?? 'unknown'}`,
    bindHost: port.host,
    connectHost: connectHostForBindHost(port.host),
    port: port.port,
    pid: port.pid,
    processName: displayProcessName(port),
    protocol: inferProtocol(port.port)
  }

  if (owner) {
    // Only live metadata can pin or evict a banner. Late results need prior validation.
    const entry: CachedAdvertisedUrl | undefined = urlWatcher?.lookup(
      owner.worktreeId,
      port.port,
      mode === 'live' ? port.pid : undefined,
      port
    )
    const listenerPid =
      entry?.validatedListenerPid ??
      entry?.reprintListenerPid ??
      (mode === 'metadata-skipped' ? entry?.snapshotListenerPid : undefined)
    const advertised =
      mode === 'live' || (port.pid !== undefined && listenerPid === port.pid) ? entry : undefined
    return {
      ...base,
      // Clients enable Stop from the PID. URL validation above still needs the observed PID.
      pid: probe?.hostId === LOCAL_EXECUTION_HOST_ID && probe.instanceId ? port.pid : undefined,
      protocol: advertised?.protocol ?? base.protocol,
      kind: 'workspace',
      ...(port.socketId ? { socketId: port.socketId } : {}),
      owner,
      ...(advertised ? { advertisedUrl: advertised.origin } : {})
    }
  }
  if (isContainer ?? isContainerProcess(port)) {
    return { ...base, kind: 'container' }
  }
  return { ...base, kind: 'external' }
}

export function reconcileAdvertisedUrls(
  ports: readonly AttributedListeningPort[],
  worktrees: readonly NormalizedWorkspacePortProbe[],
  urlWatcher: Pick<AdvertisedUrlWatcher, 'reconcileWorkspaces'> &
    Partial<Pick<AdvertisedUrlWatcher, 'getTrackedWorktreeIds'>>,
  scannedWorktreeIds?: ReadonlySet<string>,
  fullScan = false,
  isCurrent?: (worktreeId: string) => boolean
): void {
  const observationsByWorktree = new Map<string, RawListeningPort[]>()
  if (urlWatcher.getTrackedWorktreeIds && scannedWorktreeIds) {
    for (const { port, owner } of ports) {
      if (!owner) {
        continue
      }
      const list = observationsByWorktree.get(owner.worktreeId) ?? []
      list.push(port)
      observationsByWorktree.set(owner.worktreeId, list)
    }
    for (const worktreeId of urlWatcher.getTrackedWorktreeIds()) {
      if (scannedWorktreeIds.has(worktreeId) && !observationsByWorktree.has(worktreeId)) {
        observationsByWorktree.set(worktreeId, [])
      }
    }
  } else {
    for (const worktree of worktrees) {
      observationsByWorktree.set(worktree.worktree.id, [])
    }
    for (const { port, owner } of ports) {
      if (owner) {
        observationsByWorktree.get(owner.worktreeId)?.push(port)
      }
    }
  }
  // Invalidate disappeared/changed listeners before lazy lookup can pin a stale banner.
  if (isCurrent) {
    for (const id of observationsByWorktree.keys()) {
      if (!isCurrent(id)) {
        observationsByWorktree.delete(id)
      }
    }
  }
  urlWatcher.reconcileWorkspaces(observationsByWorktree, fullScan, isCurrent)
}

export function compareWorkspacePorts(a: WorkspacePort, b: WorkspacePort): number {
  const aRank = a.kind === 'workspace' ? 0 : a.kind === 'container' ? 1 : 2
  const bRank = b.kind === 'workspace' ? 0 : b.kind === 'container' ? 1 : 2
  return aRank - bRank || a.port - b.port || a.connectHost.localeCompare(b.connectHost)
}

function inferProtocol(port: number): 'http' | 'https' | 'unknown' {
  if (HTTPS_PORTS.has(port)) {
    return 'https'
  }
  return HTTP_PORTS.has(port) ? 'http' : 'unknown'
}

const CONTAINER_TOKEN_RE = /\bcontainer/
const COM_PREFIX_RE = /\bcom\./

function isWordChar(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 97 && code <= 122) || code === 95
}

function isContainerTokenChar(code: number): boolean {
  return isWordChar(code) || code === 46 || code === 45
}

// Match com.<[\w.-]+>.backend linearly; the single-regex form backtracks quadratically on dot-heavy Java classpaths.
function hasComBackendToken(haystack: string): boolean {
  let i = 0
  while (i < haystack.length) {
    if (!isContainerTokenChar(haystack.charCodeAt(i))) {
      i++
      continue
    }
    const start = i
    while (i < haystack.length && isContainerTokenChar(haystack.charCodeAt(i))) {
      i++
    }
    if (i - start < 13) {
      continue
    }
    const token = haystack.slice(start, i)
    const comMatch = COM_PREFIX_RE.exec(token)
    if (!comMatch) {
      continue
    }
    let backend = token.indexOf('.backend', comMatch.index + 5)
    while (backend !== -1) {
      const end = backend + 8
      if (end === token.length || !isWordChar(token.charCodeAt(end))) {
        return true
      }
      backend = token.indexOf('.backend', backend + 1)
    }
  }
  return false
}

function isContainerProcess(port: Pick<RawListeningPort, 'processName' | 'commandLine'>): boolean {
  const haystack = `${port.processName ?? ''} ${port.commandLine ?? ''}`.toLowerCase()
  if (CONTAINER_TOKEN_RE.test(haystack)) {
    return true
  }
  return haystack.includes('.backend') && hasComBackendToken(haystack)
}

function toOwner(match: WorkspacePortMatch | undefined): WorkspacePortOwner | undefined {
  if (!match) {
    return undefined
  }
  const { probe: worktree, confidence } = match
  return {
    worktreeId: worktree.id,
    repoId: worktree.repoId,
    displayName: worktree.displayName,
    path: worktree.checkoutPath ?? worktree.path,
    confidence
  }
}

function normalizeComparablePath(input: string): string {
  if (input.startsWith('/')) {
    // Windows may evaluate remote POSIX paths; native resolve would reinterpret /repo as G:/repo.
    return normalizeComparableText(path.posix.resolve(input))
  }
  return normalizeComparableText(path.resolve(input))
}

function normalizeComparableText(input: string): string {
  // POSIX names may contain a literal backslash; only Windows paths need separator folding.
  return process.platform === 'win32'
    ? input.replace(/[\\/]+/g, '/').toLowerCase()
    : input.replace(/\/+/g, '/')
}
