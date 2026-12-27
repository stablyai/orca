/** The distro's projects no earlier move took: one selection for the plan and for the check before it. */
import {
  WSL_MOVE_CUTOVER_PHASES,
  isWslMoveCutoverFinished,
  wslMoveJournalKey,
  type WslMoveCutover
} from '../../../../shared/wsl-move/wsl-move-cutover'
import {
  listWslMoveCutoverChain,
  scanWslMoveCutovers
} from '../cutover-recovery/wsl-move-cutover-journal'
import { listWslMoveOwedHostAborts } from '../cutover-recovery/wsl-move-owed-host-aborts'
import {
  wslMoveRowKey,
  wslMoveScopeRefs,
  type WslMoveRowRef
} from '../cutover-recovery/wsl-move-retained-source'
import {
  collectWslMoveScope,
  type WslMoveScope,
  type WslMoveScopeDrives,
  type WslMoveScopeState
} from './wsl-move-scope'

const COMMITTED_FROM = WSL_MOVE_CUTOVER_PHASES.indexOf('destination-committed')

export type WslMoveUntakenProjects = {
  /** The distro's newest move, finished or not. */
  head: Readonly<WslMoveCutover> | undefined
  /** Newest move per row: what the host holds for it now. */
  taken: ReadonlyMap<string, { ref: WslMoveRowRef; owner: Readonly<WslMoveCutover> }>
  scope: WslMoveScope
  untaken: WslMoveRowRef[]
  /** Another distro's host owns these, even if an older build has since pointed them here. */
  ownedElsewhere: WslMoveRowRef[]
}

export const wslMoveRefsOf = (scope: {
  repoIds: readonly string[]
  folderWorkspaceIds: readonly string[]
}): WslMoveRowRef[] => [
  ...scope.repoIds.map((id) => ({ kind: 'repo' as const, id })),
  ...scope.folderWorkspaceIds.map((id) => ({ kind: 'folder' as const, id }))
]

/** Throws only when the journal cannot be read. */
export function readWslMoveUntakenProjects(
  userDataPath: string,
  state: WslMoveScopeState,
  distro: string,
  drives: WslMoveScopeDrives
): WslMoveUntakenProjects {
  const journalKey = wslMoveJournalKey(distro)
  const chain = listWslMoveCutoverChain(userDataPath, journalKey)
  const taken = new Map<string, { ref: WslMoveRowRef; owner: Readonly<WslMoveCutover> }>()
  for (const cutover of chain) {
    for (const ref of wslMoveScopeRefs(cutover)) {
      taken.set(wslMoveRowKey(ref), { ref, owner: cutover })
    }
  }
  const elsewhere = new Set(
    scanWslMoveCutovers(userDataPath)
      .filter(
        (cutover) =>
          cutover.journalKey !== journalKey &&
          WSL_MOVE_CUTOVER_PHASES.indexOf(cutover.phase) >= COMMITTED_FROM
      )
      .flatMap((cutover) => wslMoveScopeRefs(cutover).map(wslMoveRowKey))
  )
  const scope = collectWslMoveScope(state, distro, drives)
  const left = wslMoveRefsOf(scope).filter((ref) => !taken.has(wslMoveRowKey(ref)))
  return {
    head: chain.at(-1),
    taken,
    scope,
    untaken: left.filter((ref) => !elsewhere.has(wslMoveRowKey(ref))),
    ownedElsewhere: left.filter((ref) => elsewhere.has(wslMoveRowKey(ref)))
  }
}

/**
 * Whether a move of the distro could take, finish, clean up or report anything, from local records
 * alone. Only its host knows which projects it already holds, so those count.
 */
export function mayHaveWslMoveWork(
  userDataPath: string,
  state: WslMoveScopeState,
  distro: string,
  drives: WslMoveScopeDrives
): boolean {
  const { head, untaken, scope } = readWslMoveUntakenProjects(userDataPath, state, distro, drives)
  return (
    untaken.length > 0 ||
    scope.refused.length > 0 ||
    (head !== undefined && !isWslMoveCutoverFinished(head)) ||
    listWslMoveOwedHostAborts(userDataPath).some(
      (owed) => owed.journalKey === wslMoveJournalKey(distro)
    )
  )
}
