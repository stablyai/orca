/**
 * The local projects a WSL host now owns, as the desktop lists them: read-only entries whose
 * existing chats stay on this computer (owner decision, option C). Separate from the repo and
 * folder lists so no caller can mistake one for a normal, editable project.
 */
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WslMovedProject } from '../../../../shared/wsl-move/wsl-moved-project'
import {
  isLocalWslMoveRow,
  isWslMoveFenceReadable,
  wslMoveHostDistro
} from '../quiescence/wsl-move-scope-guard'
import {
  readWslMovedChatRecord,
  reconcileWslMovedChatRecord,
  writeWslMovedChatRecord,
  wslMovedRecordKey
} from './wsl-moved-chat-record'
import { journalWslMovedProjects, repairWslMovedChatRecord } from './wsl-moved-chat-record-repair'
import { sameWslMovedProjects } from '../../../../shared/wsl-move/wsl-moved-project'

type MovedRepoRow = Pick<Repo, 'id' | 'displayName' | 'path' | 'connectionId' | 'executionHostId'>
type MovedFolderRow = Pick<
  FolderWorkspace,
  'id' | 'name' | 'folderPath' | 'connectionId' | 'executionHostId'
>

export function listWslMovedProjects(
  repos: readonly MovedRepoRow[],
  folderWorkspaces: readonly MovedFolderRow[]
): WslMovedProject[] {
  const moved: WslMovedProject[] = []
  for (const repo of repos) {
    const distro = isLocalWslMoveRow(repo) ? wslMoveHostDistro({ repoId: repo.id }) : null
    if (distro) {
      const { id, displayName, path } = repo
      moved.push({ kind: 'repo', id, displayName, path, distro })
    }
  }
  for (const folder of folderWorkspaces) {
    const distro = isLocalWslMoveRow(folder)
      ? wslMoveHostDistro({ folderWorkspaceId: folder.id })
      : null
    if (distro) {
      const { id, name, folderPath } = folder
      moved.push({ kind: 'folder', id, displayName: name, path: folderPath, distro })
    }
  }
  return moved
}

type MovedRows = { repos: readonly MovedRepoRow[]; folderWorkspaces: readonly MovedFolderRow[] }

/** The moved projects, recorded idempotently as they list; one whose row is gone lists from the record. */
export function listAndRecordWslMovedProjects(
  userDataPath: string,
  readRows: () => MovedRows
): Promise<WslMovedProject[]> {
  // One at a time: overlapping listings would race their read-then-write of the record.
  const next = recording.then(() => listAndRecord(userDataPath, readRows))
  recording = next.catch(() => undefined)
  return next
}

let recording: Promise<unknown> = Promise.resolve()

async function listAndRecord(
  userDataPath: string,
  readRows: () => MovedRows
): Promise<WslMovedProject[]> {
  const recorded =
    (await readWslMovedChatRecord(userDataPath)) ?? (await repairWslMovedChatRecord(userDataPath))
  // Rows and journal read after the await, so the record never lags a move or undo made meanwhile.
  const { repos, folderWorkspaces } = readRows()
  const derived = listWslMovedProjects(repos, folderWorkspaces)
  const localRowKeys = new Set([
    ...repos.filter(isLocalWslMoveRow).map(({ id }) => wslMovedRecordKey({ kind: 'repo', id })),
    ...folderWorkspaces
      .filter(isLocalWslMoveRow)
      .map(({ id }) => wslMovedRecordKey({ kind: 'folder', id }))
  ])
  // The journal names every row-less moved project too, so an unreadable or lagging record never hides one.
  const recordedKeys = new Set((recorded ?? []).map(wslMovedRecordKey))
  const journalRowless = (journalWslMovedProjects(userDataPath) ?? []).filter((project) => {
    const key = wslMovedRecordKey(project)
    return !localRowKeys.has(key) && !recordedKeys.has(key)
  })
  if (recorded === null) {
    // Never overwrite a record this build cannot read; the rows and journal still list what they hold.
    return [...derived, ...journalRowless]
  }
  const { listed, persisted } = reconcileWslMovedChatRecord({
    derived,
    localRowKeys,
    fenceReadable: isWslMoveFenceReadable(),
    journalHostOwns: (project) =>
      wslMoveHostDistro(
        project.kind === 'repo' ? { repoId: project.id } : { folderWorkspaceId: project.id }
      ) !== null,
    recorded: [...recorded, ...journalRowless]
  })
  if (!sameWslMovedProjects(recorded, persisted)) {
    try {
      await writeWslMovedChatRecord(userDataPath, persisted)
    } catch (error) {
      // The rows still hold every moved project; the next listing retries.
      console.warn('[wsl-move] Could not record the moved projects:', error)
    }
  }
  return listed
}
