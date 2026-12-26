/** Projects whose folder a copied distro lacks: a copy can be older than a project still on this computer. */
import { wslMoveJournalKey } from '../../../../shared/wsl-move/wsl-move-cutover'
import { wslMoveSourcePathToLinux } from '../../../../shared/wsl-move/wsl-mapped-drive-paths'
import { readWslMoveChainSummary } from '../cutover-recovery/wsl-move-cutover-journal'
import { wslMoveRowKey } from '../cutover-recovery/wsl-move-retained-source'
import type { WslMoveDriverDeps, WslMoveHost } from '../execution/wsl-move-driver-ports'
import { isLocalWslMoveRow } from '../quiescence/wsl-move-scope-guard'
import type { WslMoveScopeDrives, WslMoveScopeState } from './wsl-move-scope'
import { readWslMoveUntakenProjects } from './wsl-move-untaken-projects'

/** `wslMoveRowKey`s; empty while every finished move went into this very distro. Throws when the host can't tell. */
export async function readWslMoveMissingFolders(
  { userDataPath, foldersPresent }: Pick<WslMoveDriverDeps, 'userDataPath' | 'foldersPresent'>,
  state: WslMoveScopeState,
  distro: string,
  host: Pick<WslMoveHost, 'environmentId' | 'distroGuid'>,
  drives: WslMoveScopeDrives
): Promise<ReadonlySet<string>> {
  const { finished } = readWslMoveChainSummary(userDataPath, wslMoveJournalKey(distro))
  const copied = [finished, ...(finished?.earlier ?? [])].some(
    (move) => move?.distroGuid && host.distroGuid && move.distroGuid !== host.distroGuid
  )
  if (!foldersPresent || !copied) {
    return new Set()
  }
  const { untaken } = readWslMoveUntakenProjects(userDataPath, state, distro, drives)
  const wanted = new Set(untaken.map(wslMoveRowKey))
  const folders = [
    ...state.repos
      .filter(isLocalWslMoveRow)
      .map(({ id, path }) => ({ key: wslMoveRowKey({ kind: 'repo', id }), path })),
    ...state.folderWorkspaces.filter(isLocalWslMoveRow).map(({ id, folderPath }) => ({
      key: wslMoveRowKey({ kind: 'folder', id }),
      path: folderPath
    }))
  ].flatMap(({ key, path }) => {
    const linuxPath = wanted.has(key)
      ? wslMoveSourcePathToLinux(path, distro, drives.mappedDrives)
      : null
    return linuxPath ? [{ key, linuxPath }] : []
  })
  if (folders.length === 0) {
    return new Set()
  }
  const present = await foldersPresent(
    host.environmentId,
    distro,
    folders.map(({ linuxPath }) => linuxPath)
  )
  return new Set(folders.flatMap(({ key, linuxPath }) => (present.has(linuxPath) ? [] : [key])))
}
