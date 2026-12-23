import { canonicalWorktreePath } from '../../git/worktrees/catalog/worktree-path-comparison'
import {
  isPathInsideOrEqual,
  normalizeRuntimePathForComparison
} from '../../../shared/file-access/cross-platform-path'
import {
  TERMINAL_REMOVAL_IN_PROGRESS_MESSAGE,
  WATCHER_REMOVAL_IN_PROGRESS_MESSAGE
} from '../../../shared/worktree/removal/removal-fence-error'

// Identity tokens let timed-out removals abandon exact installs without late completions releasing newer fences.
type WatcherInstallToken = symbol

type WatcherRemovalGateState = {
  key: string
  connectionId: string | null
  rootPath: string
  installs: Set<WatcherInstallToken>
  removalCount: number
  installDrainWaiters: Set<() => void>
}

export type WatcherRemovalGate = {
  ready: Promise<void>
  /** Abandon only installs whose ready wait timed out, preventing repeated full-budget waits for wedged work. */
  abandonPendingInstalls(): void
  release(): void
}

export class WatcherRemovalInProgressError extends Error {
  readonly code = 'watcher_removal_in_progress'

  constructor() {
    super(WATCHER_REMOVAL_IN_PROGRESS_MESSAGE)
    this.name = 'WatcherRemovalInProgressError'
  }
}

export class TerminalRemovalInProgressError extends Error {
  readonly code = 'terminal_removal_in_progress'

  constructor() {
    super(TERMINAL_REMOVAL_IN_PROGRESS_MESSAGE)
    this.name = 'TerminalRemovalInProgressError'
  }
}

const states = new Map<string, WatcherRemovalGateState>()

export type RemovalSensitiveInstall = (() => void) & { isCurrent(): boolean }

export function beginWatcherInstall(
  rootPath: string,
  connectionId?: string
): RemovalSensitiveInstall {
  return beginRemovalSensitiveInstall(
    rootPath,
    connectionId,
    () => new WatcherRemovalInProgressError(),
    { fenceAncestorRoots: true }
  )
}

export function beginTerminalInstall(rootPath: string, connectionId?: string): () => void {
  // A shell rooted above the removed path holds nothing inside it, so only fence roots at or inside it.
  return beginRemovalSensitiveInstall(
    rootPath,
    connectionId,
    () => new TerminalRemovalInProgressError(),
    { fenceAncestorRoots: false }
  )
}

function beginRemovalSensitiveInstall(
  rootPath: string,
  connectionId: string | undefined,
  createRemovalError: () => Error,
  { fenceAncestorRoots }: { fenceAncestorRoots: boolean }
): RemovalSensitiveInstall {
  const normalizedRoot = removalRootComparisonKey(rootPath, connectionId)
  // PTY worktree and cwd roots may overlap; both must respect active removal fences.
  if (
    matchingHostStates(connectionId).some(
      (state) =>
        state.removalCount > 0 &&
        (isPathInsideOrEqual(state.rootPath, normalizedRoot) ||
          (fenceAncestorRoots && isPathInsideOrEqual(normalizedRoot, state.rootPath)))
    )
  ) {
    throw createRemovalError()
  }
  const key = watcherRemovalGateKey(normalizedRoot, connectionId)
  const state = states.get(key) ?? createState(key, normalizedRoot, connectionId)
  const token: WatcherInstallToken = Symbol(normalizedRoot)
  state.installs.add(token)
  return Object.assign(
    () => {
      if (state.installs.delete(token) && state.installs.size === 0) {
        resolveInstallDrain(state)
      }
    },
    { isCurrent: () => state.installs.has(token) }
  )
}

export function acquireWatcherRemovalGate(
  rootPath: string,
  connectionId?: string
): WatcherRemovalGate {
  const normalizedRoot = removalRootComparisonKey(rootPath, connectionId)
  const hostStates = matchingHostStates(connectionId)
  if (
    hostStates.some(
      (state) =>
        state.removalCount > 0 &&
        (isPathInsideOrEqual(state.rootPath, normalizedRoot) ||
          isPathInsideOrEqual(normalizedRoot, state.rootPath))
    )
  ) {
    // Desktop and runtime deduplicate separately; the shared root fence prevents concurrent destructive runs.
    throw new Error('Worktree deletion already in progress')
  }
  const key = watcherRemovalGateKey(normalizedRoot, connectionId)
  const state = states.get(key) ?? createState(key, normalizedRoot, connectionId)
  state.removalCount++
  // Parent removal must also wait for installs admitted under descendant roots.
  const fenced = matchingHostStates(connectionId)
    .filter(
      (candidate) =>
        candidate.installs.size > 0 && isPathInsideOrEqual(normalizedRoot, candidate.rootPath)
    )
    .map((candidate) => ({ state: candidate, tokens: new Set(candidate.installs) }))
  const drains = fenced.map(
    ({ state: candidate }) =>
      new Promise<void>((resolve) => candidate.installDrainWaiters.add(resolve))
  )
  const ready = drains.length === 0 ? Promise.resolve() : Promise.all(drains).then(() => undefined)
  let released = false
  return {
    ready,
    abandonPendingInstalls: () => {
      for (const { state: candidate, tokens } of fenced) {
        for (const token of tokens) {
          candidate.installs.delete(token)
        }
        if (candidate.installs.size === 0) {
          resolveInstallDrain(candidate)
        }
      }
    },
    release: () => {
      if (released) {
        return
      }
      released = true
      state.removalCount--
      deleteIdleState(key, state)
    }
  }
}

export function isWatcherRemovalInProgressError(
  error: unknown
): error is WatcherRemovalInProgressError {
  return error instanceof WatcherRemovalInProgressError
}

function removalRootComparisonKey(rootPath: string, connectionId?: string): string {
  // Remote roots keep the owning host's path semantics.
  return normalizeRuntimePathForComparison(
    connectionId === undefined ? canonicalWorktreePath(rootPath) : rootPath
  )
}

function watcherRemovalGateKey(normalizedRoot: string, connectionId?: string): string {
  // Fence physical Windows-equivalent paths separately for each local/SSH host.
  return JSON.stringify([connectionId ?? null, normalizedRoot])
}

function matchingHostStates(connectionId?: string): WatcherRemovalGateState[] {
  const host = connectionId ?? null
  return [...states.values()].filter((state) => state.connectionId === host)
}

function createState(
  key: string,
  rootPath: string,
  connectionId?: string
): WatcherRemovalGateState {
  const state = {
    key,
    connectionId: connectionId ?? null,
    rootPath,
    installs: new Set<WatcherInstallToken>(),
    removalCount: 0,
    installDrainWaiters: new Set<() => void>()
  }
  states.set(key, state)
  return state
}

function resolveInstallDrain(state: WatcherRemovalGateState): void {
  for (const resolve of state.installDrainWaiters) {
    resolve()
  }
  state.installDrainWaiters.clear()
  deleteIdleState(state.key, state)
}

function deleteIdleState(key: string, state: WatcherRemovalGateState): void {
  if (state.installs.size === 0 && state.removalCount === 0 && states.get(key) === state) {
    states.delete(key)
  }
}
