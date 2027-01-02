// Require a complete daemon census under the move fence; unavailable evidence cannot prove exit.
import {
  parsePtySessionId,
  PTY_SESSION_ID_SEPARATOR,
  WORKTREE_ID_SEPARATOR
} from '#shared/terminal/pty/lifecycle/pty-session-id-format'
import {
  comparableWslPath,
  isAtOrUnder,
  isLinuxSpelled
} from '../manifest-scope/wsl-move-comparable-path'
import { splitWorktreeIdForFilesystem } from '#shared/worktree/id'
import type { SessionInfo } from '../../../daemon/protocol/daemon-session-info'
import type { WslMappedDrive } from '#shared/wsl-move/wsl-mapped-drive-paths'
import type { WslMoveOtherDaemon } from '#shared/wsl-move/wsl-move-other-daemon'
import type { WslMoveLiveTerminalKind } from '#shared/wsl-move/wsl-move-live-terminal'
import type { WslMovePauseReason } from '#shared/wsl-move/wsl-move-pause-reason'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { errorMessage } from '#shared/errors/error-message'

export type WslMoveExitProof =
  | { verdict: 'exited' }
  | {
      verdict: 'live'
      sessionIds: string[]
      terminalNames: string[]
      liveTerminal: WslMoveLiveTerminalKind
    }
  | {
      verdict: 'unverifiable'
      reason: string
      pauseReason: Extract<WslMovePauseReason, `exit_${string}`>
      /** The terminals in the way that have a tab to name. */
      terminalNames?: string[]
      otherDaemon?: WslMoveOtherDaemon
    }

/** Folders a terminal was last known in; `complete` is false when a saved record can't be read. */
export type WslMoveSavedFolders = { folders: readonly string[]; complete: boolean }

type KnownFolders = WslMoveSavedFolders & { from: 'reported' | 'saved' }

type CensusSession = Pick<SessionInfo, 'sessionId' | 'isAlive' | 'cwd' | 'wslDistro'>

/** An in-process terminal: `cwd` is where it started, and nothing reports a later move. */
type WslMoveFallbackSession = {
  id: string
  cwd: string
  worktreeId?: string
  wslDistro?: string | null
}

type WslMoveExitProofSources = {
  /** Null unless every daemon generation answered. */
  listSessions: () => Promise<readonly CensusSession[] | null>
  /** Degraded-mode PTYs absent from daemon censuses. */
  listFallbackSessions: () => Promise<readonly WslMoveFallbackSession[]>
  /** A running daemon the listing above leaves out, so its terminals are unseen. */
  findUnlistedDaemon: () => Promise<WslMoveOtherDaemon | null>
  /** Asked only for a shell that has not reported its folder. */
  savedFolders: (sessionId: string) => Promise<WslMoveSavedFolders>
  /** A `folder:<id>` key names no path of its own. */
  folderPath: (workspaceKey: string) => string | null
  terminalName: (sessionId: string) => string | null
  isScopeFenced: () => boolean
}

export type WslMoveExitProofScope = {
  distro: string
  /** The move's mapped drives, from its cutover: a Windows shell in `W:\x` is in the distro. */
  mappedDrives?: readonly WslMappedDrive[]
  /** Session workspace keys: <repoId>::<path> or folder:<id>. */
  workspaceKeys: ReadonlySet<string>
  /** Cover sessions whose IDs predate the minted workspace format. */
  sessionIds: ReadonlySet<string>
}

type Attribution = 'in-scope' | 'elsewhere' | 'unknown'

export async function proveWslMoveTerminalsExited(
  sources: WslMoveExitProofSources,
  scope: WslMoveExitProofScope
): Promise<WslMoveExitProof> {
  const unproven = (reason: string): WslMoveExitProof => ({
    verdict: 'unverifiable',
    reason,
    pauseReason: 'exit_unverifiable'
  })
  try {
    if (!sources.isScopeFenced()) {
      return unproven('new terminals are not fenced for the move')
    }
    const proof = await proveFromCensus(sources, scope)
    return sources.isScopeFenced() ? proof : unproven('the move fence lifted during the census')
  } catch (error) {
    return unproven(errorMessage(error))
  }
}

async function proveFromCensus(
  sources: WslMoveExitProofSources,
  scope: WslMoveExitProofScope
): Promise<WslMoveExitProof> {
  const sessions = await sources.listSessions()
  if (sessions === null) {
    // Never list or retry here: a crashed daemon's shells outlive it, and its replacement lists none.
    return {
      verdict: 'unverifiable',
      reason: 'a daemon generation did not answer',
      pauseReason: 'exit_daemon_silent'
    }
  }
  const fallback = await sources.listFallbackSessions()
  const area = moveArea(scope, sources.folderPath)
  const daemonTerminals = await Promise.all(
    sessions
      .filter((session) => session.isAlive)
      .map(async ({ sessionId, cwd, wslDistro }) => ({
        sessionId,
        kind: terminalKind(sessionId, parsePtySessionId(sessionId).worktreeId, scope, area),
        attribution: attributeTerminal(
          { sessionId, ownerId: parsePtySessionId(sessionId).worktreeId, wslDistro },
          cwd
            ? { folders: [cwd], complete: true, from: 'reported' }
            : { ...(await sources.savedFolders(sessionId)), from: 'saved' },
          scope,
          area,
          sources.folderPath
        )
      }))
  )
  const fallbackTerminals = fallback.map(({ id, cwd, worktreeId, wslDistro }) => ({
    sessionId: id,
    kind:
      worktreeId === FLOATING_TERMINAL_WORKTREE_ID
        ? ('floating' as const)
        : terminalKind(id, fallbackOwnerId(id, worktreeId), scope, area),
    attribution: attributeTerminal(
      { sessionId: id, ownerId: fallbackOwnerId(id, worktreeId), wslDistro },
      { folders: cwd ? [cwd] : [], complete: true, from: 'reported' },
      scope,
      area,
      sources.folderPath
    )
  }))
  const idsOf = (terminals: typeof daemonTerminals, attribution: Attribution): string[] =>
    terminals.flatMap((each) => (each.attribution === attribution ? [each.sessionId] : []))
  const namesOf = (ids: readonly string[]): string[] => [
    ...new Set(ids.flatMap((id) => sources.terminalName(id) ?? []))
  ]
  const terminals = [...daemonTerminals, ...fallbackTerminals]
  const live = idsOf(terminals, 'in-scope')
  if (live.length > 0) {
    const kinds = new Set(
      terminals.flatMap(({ attribution, kind }) => (attribution === 'in-scope' ? [kind] : []))
    )
    const [kind] = kinds
    return {
      verdict: 'live',
      sessionIds: live,
      terminalNames: namesOf(live),
      liveTerminal: kinds.size === 1 ? kind : 'mixed'
    }
  }
  const unknown = idsOf(daemonTerminals, 'unknown')
  if (unknown.length > 0) {
    return {
      verdict: 'unverifiable',
      reason: `live terminals with no known workspace: ${unknown.join(', ')}`,
      pauseReason: 'exit_unknown_terminal',
      terminalNames: namesOf(unknown)
    }
  }
  const outside = idsOf(fallbackTerminals, 'unknown')
  if (outside.length > 0) {
    return {
      verdict: 'unverifiable',
      reason: `terminals outside the daemon with no known workspace: ${outside.join(', ')}`,
      pauseReason: 'exit_outside_daemon',
      terminalNames: namesOf(outside)
    }
  }
  const otherDaemon = await sources.findUnlistedDaemon()
  return otherDaemon
    ? {
        verdict: 'unverifiable',
        reason: `a daemon outside the census may hold terminals: ${otherDaemon}`,
        pauseReason: 'exit_other_daemon',
        otherDaemon
      }
    : { verdict: 'exited' }
}

type MovedRoot = { path: string; folderWorkspace: boolean }
type MoveArea = { scopeKeys: ReadonlySet<string>; roots: readonly MovedRoot[] }

function moveArea(
  scope: WslMoveExitProofScope,
  folderPath: WslMoveExitProofSources['folderPath']
): MoveArea {
  const keys = [...scope.workspaceKeys]
  return {
    scopeKeys: new Set(keys.map((key) => comparableKey(key, scope))),
    roots: keys.flatMap((key) => {
      const projectPath = keyPath(key)
      const path = projectPath ?? folderPath(key)
      if (path === null) {
        throw new Error('a workspace in the move has no known folder')
      }
      const root = comparableWslPath(path, scope.distro, scope.mappedDrives)
      return root === null ? [] : [{ path: root, folderWorkspace: projectPath === null }]
    })
  }
}

/** The project a terminal belongs to; a floating or setup terminal's workspace is not one. */
function fallbackOwnerId(id: string, worktreeId: string | undefined): string | null {
  return (
    (worktreeId ? parsePtySessionId(`${worktreeId}@@`).worktreeId : null) ??
    parsePtySessionId(id).worktreeId
  )
}

function belongsToMove(
  sessionId: string,
  ownerId: string | null,
  scope: WslMoveExitProofScope,
  { scopeKeys }: MoveArea
): boolean {
  return (
    scope.sessionIds.has(sessionId) ||
    (ownerId !== null && scopeKeys.has(comparableKey(ownerId, scope)))
  )
}

function terminalKind(
  sessionId: string,
  ownerId: string | null,
  scope: WslMoveExitProofScope,
  area: MoveArea
): WslMoveLiveTerminalKind {
  if (belongsToMove(sessionId, ownerId, scope, area)) {
    return 'moved_listed'
  }
  if (sessionId.startsWith(`${FLOATING_TERMINAL_WORKTREE_ID}${PTY_SESSION_ID_SEPARATOR}`)) {
    return 'floating'
  }
  return ownerId === null ? 'no_owner' : 'other_project'
}

function attributeTerminal(
  terminal: { sessionId: string; ownerId: string | null; wslDistro?: string | null },
  known: KnownFolders,
  scope: WslMoveExitProofScope,
  area: MoveArea,
  folderPath: WslMoveExitProofSources['folderPath']
): Attribution {
  const { sessionId, ownerId, wslDistro } = terminal
  if (belongsToMove(sessionId, ownerId, scope, area)) {
    return 'in-scope'
  }
  const ownRoot = ownerId === null ? null : ownerRoot(ownerId, scope, folderPath)
  const attributions = known.folders.map((cwd) =>
    attributeByCwd(
      { cwd, wslDistro },
      scope,
      movedRootsFor(cwd, ownRoot, known.from, scope, area.roots)
    )
  )
  // Another workspace's shell can still be in a moved folder.
  if (attributions.includes('in-scope')) {
    return 'in-scope'
  }
  if (ownerId !== null) {
    return 'elsewhere'
  }
  return known.complete && attributions.length > 0 && !attributions.includes('unknown')
    ? 'elsewhere'
    : 'unknown'
}

function ownerRoot(
  ownerId: string,
  { distro, mappedDrives }: WslMoveExitProofScope,
  folderPath: WslMoveExitProofSources['folderPath']
): string | null {
  const path = splitWorktreeIdForFilesystem(ownerId)?.worktreePath ?? folderPath(ownerId)
  return path === null ? null : comparableWslPath(path, distro, mappedDrives)
}

/**
 * A terminal still in its own project, which isn't moving, stays open even when that project sits
 * inside a moved folder. One that reports a folder inside a moved repository always counts.
 */
function movedRootsFor(
  cwd: string,
  ownRoot: string | null,
  from: KnownFolders['from'],
  { distro, mappedDrives }: WslMoveExitProofScope,
  roots: readonly MovedRoot[]
): string[] {
  const path = comparableWslPath(cwd, distro, mappedDrives)
  const inOwnProject = path !== null && ownRoot !== null && isAtOrUnder(path, ownRoot)
  return roots
    .filter(
      (root) =>
        !inOwnProject ||
        !isAtOrUnder(ownRoot, root.path) ||
        (from === 'reported' && !root.folderWorkspace)
    )
    .map((root) => root.path)
}

function attributeByCwd(
  { cwd, wslDistro }: { cwd: string; wslDistro?: string | null },
  { distro, mappedDrives }: Pick<WslMoveExitProofScope, 'distro' | 'mappedDrives'>,
  roots: readonly string[]
): Attribution {
  const inDistro = typeof wslDistro === 'string' && sameDistro(wslDistro, distro)
  const path = comparableWslPath(cwd, distro, mappedDrives)
  const underRoot = path !== null && roots.some((root) => isAtOrUnder(path, root))
  // A POSIX folder is a Linux path only inside WSL. A Git Bash `/c/...` is not, but a native-tagged
  // or untagged `wsl.exe` shell's may be, so only one in a moved folder stays unknown.
  if (isLinuxSpelled(cwd) && !inDistro) {
    return typeof wslDistro !== 'string' && underRoot ? 'unknown' : 'elsewhere'
  }
  // A known folder outside the move is outside it, even in the moving distro: other projects there
  // keep their terminals open through a move.
  return underRoot ? 'in-scope' : 'elsewhere'
}

function keyPath(key: string): string | null {
  const separator = key.indexOf(WORKTREE_ID_SEPARATOR)
  return separator <= 0 ? null : key.slice(separator + WORKTREE_ID_SEPARATOR.length)
}

// Canonicalize distro case, UNC aliases, Linux spelling and trailing separators.
function comparableKey(
  key: string,
  { distro, mappedDrives }: Pick<WslMoveExitProofScope, 'distro' | 'mappedDrives'>
): string {
  const path = keyPath(key)
  const comparable = path === null ? null : comparableWslPath(path, distro, mappedDrives)
  if (comparable === null) {
    return key
  }
  return `${key.slice(0, key.indexOf(WORKTREE_ID_SEPARATOR))}${WORKTREE_ID_SEPARATOR}${comparable}`
}

function sameDistro(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase()
}
