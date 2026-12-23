/**
 * A damaged moved-chat record never heals by itself, and while it stays unreadable every sweep that
 * needs it stays off. The readable journal names every project a host owns, which is all the record
 * may hold then, so it can be rebuilt from it. The damaged file is kept beside the new one.
 */
import type { WslMovedProject } from '../../../../shared/wsl-move/wsl-moved-project'
import {
  WSL_MOVE_CUTOVER_PHASES,
  wslMoveCutoverScope
} from '../../../../shared/wsl-move/wsl-move-cutover'
import { toWindowsWslUncPath } from '../../../../shared/file-access/wsl-paths'
import {
  scanWslMoveCutovers,
  WslMoveJournalUnreadableError
} from '../cutover-recovery/wsl-move-cutover-journal'
import { writeFileDurable, durableWriteTempPath } from '../../../filesystem/durable-file-write'
import { isWslMoveFenceReadable, wslMoveHostDistro } from '../quiescence/wsl-move-scope-guard'
import {
  readWslMovedChatRecordFile,
  writeWslMovedChatRecord,
  wslMovedChatRecordPath,
  wslMovedRecordKey
} from './wsl-moved-chat-record'

const COMMITTED_FROM = WSL_MOVE_CUTOVER_PHASES.indexOf('destination-committed')

/**
 * Every project the readable journal says a host owns, from its move's manifest: the Linux path
 * under the distro's UNC root, as a row-less record entry. Null while the journal is unreadable.
 */
export function journalWslMovedProjects(userDataPath: string): WslMovedProject[] | null {
  if (!isWslMoveFenceReadable()) {
    return null
  }
  let cutovers: ReturnType<typeof scanWslMoveCutovers>
  try {
    cutovers = scanWslMoveCutovers(userDataPath)
  } catch (error) {
    if (error instanceof WslMoveJournalUnreadableError) {
      return null
    }
    throw error
  }
  const byKey = new Map<string, WslMovedProject>()
  for (const cutover of cutovers) {
    if (WSL_MOVE_CUTOVER_PHASES.indexOf(cutover.phase) < COMMITTED_FROM) {
      continue
    }
    const { distro } = cutover.manifest.source
    const { repositories, folderWorkspaces } = cutover.manifest.payload
    const scope = wslMoveCutoverScope(cutover)
    for (const repo of repositories.filter((entry) => scope.repoIds.includes(entry.id))) {
      const project = { kind: 'repo' as const, id: repo.id, displayName: repo.displayName }
      byKey.set(wslMovedRecordKey(project), {
        ...project,
        path: toWindowsWslUncPath(repo.path, distro),
        distro
      })
    }
    for (const folder of folderWorkspaces.filter((entry) =>
      scope.folderWorkspaceIds.includes(entry.id)
    )) {
      const project = { kind: 'folder' as const, id: folder.id, displayName: folder.name }
      byKey.set(wslMovedRecordKey(project), {
        ...project,
        path: toWindowsWslUncPath(folder.folderPath, distro),
        distro
      })
    }
  }
  // The fence decides which move holds a project; a later move of the same distro wins there too.
  return [...byKey.values()].flatMap((project) => {
    const ref = project.kind === 'repo' ? { repoId: project.id } : { folderWorkspaceId: project.id }
    const distro = wslMoveHostDistro(ref)
    return distro ? [{ ...project, distro }] : []
  })
}

/**
 * Rebuilds a damaged record (not JSON, or not a record) from the readable journal. A record of
 * another version, or with an entry this build can't read, may be a newer build's and stays.
 * Returns the rebuilt projects, or null when nothing was repaired.
 */
export async function repairWslMovedChatRecord(
  userDataPath: string
): Promise<WslMovedProject[] | null> {
  const read = await readWslMovedChatRecordFile(userDataPath)
  const projects =
    'failure' in read && read.failure === 'damaged' ? journalWslMovedProjects(userDataPath) : null
  if (!projects || !('raw' in read) || read.raw === undefined) {
    return null
  }
  const path = wslMovedChatRecordPath(userDataPath)
  try {
    // A copy, never a rename: the record path is never absent, and a repair racing another
    // (main and an orcad core) keeps the bytes it judged damaged, not a good record written since.
    const damaged = `${path}.damaged-${Date.now()}`
    await writeFileDurable(durableWriteTempPath(damaged), damaged, read.raw, 0o600)
    const again = await readWslMovedChatRecordFile(userDataPath)
    if (!('raw' in again) || again.raw !== read.raw) {
      return null
    }
    await writeWslMovedChatRecord(userDataPath, projects)
  } catch (error) {
    console.warn('[wsl-move] Could not rebuild the damaged moved chats record:', error)
    return null
  }
  console.warn('[wsl-move] Rebuilt the damaged moved chats record from the move journal.')
  return projects
}
