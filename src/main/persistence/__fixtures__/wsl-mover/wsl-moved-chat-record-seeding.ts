/** A moved project whose retained row is gone: its journal and moved-chat record, loaded as startup does. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { WslMovedProject } from '../../../../shared/wsl-move/wsl-moved-project'
import type { WslMoveCutover } from '../../../../shared/wsl-move/wsl-move-cutover'
import { loadWslMoveFence } from '../../moving-wsl-projects/quiescence/wsl-move-scope-guard'
import {
  loadWslMovedChatRecord,
  WSL_MOVED_CHAT_RECORD_FILE
} from '../../moving-wsl-projects/desktop-state/wsl-moved-chat-record'
import { rememberWslMovedChatRecord } from '../../moving-wsl-projects/desktop-state/wsl-moved-chat-record-lookup'
import { seedWslMoveCutover } from './wsl-move-journal-seeding'
import { wslMoveCutoverFixture } from './wsl-move-cutover-fixture'
import { WSL_MOVER_DISTRO } from './wsl-mover-profile-rows'

export const MOVED_REPO_PATH = `\\\\wsl.localhost\\${WSL_MOVER_DISTRO}\\home\\dev\\repo-1`
export const MOVED_REPO_WORKTREE_ID = `repo-1::${MOVED_REPO_PATH}`

export const MOVED_REPO: WslMovedProject = {
  kind: 'repo',
  id: 'repo-1',
  displayName: 'repo-1',
  path: MOVED_REPO_PATH,
  distro: WSL_MOVER_DISTRO
}

/** No move and an empty record, loaded as startup does, so cleanups can prove a repo unmoved. */
export function loadNoWslMoves(): () => void {
  const empty = mkdtempSync(join(tmpdir(), 'wsl-moved-chat-seed-empty-'))
  loadWslMoveFence(empty)
  rememberWslMovedChatRecord([])
  return () => rmSync(empty, { recursive: true, force: true })
}

/** Seeds and loads the move of `project`; the returned cleanup restores an empty fence and record. */
export async function seedRecordedWslMove(
  project: WslMovedProject = MOVED_REPO,
  cutover: Partial<WslMoveCutover> = {},
  distroGuid?: string
): Promise<{ userDataPath: string; cleanup: () => void }> {
  const userDataPath = mkdtempSync(join(tmpdir(), 'wsl-moved-chat-seed-'))
  const scope =
    project.kind === 'repo'
      ? { repoIds: [project.id], folderWorkspaceIds: [] }
      : { repoIds: [], folderWorkspaceIds: [project.id] }
  seedWslMoveCutover(
    userDataPath,
    wslMoveCutoverFixture('move-1', 'retained', cutover, scope, undefined, 'Ubuntu', distroGuid)
  )
  loadWslMoveFence(userDataPath)
  writeFileSync(
    join(userDataPath, WSL_MOVED_CHAT_RECORD_FILE),
    JSON.stringify({ version: 1, projects: [project] })
  )
  await loadWslMovedChatRecord(userDataPath)
  return {
    userDataPath,
    cleanup: () => {
      loadNoWslMoves()()
      rmSync(userDataPath, { recursive: true, force: true })
    }
  }
}
