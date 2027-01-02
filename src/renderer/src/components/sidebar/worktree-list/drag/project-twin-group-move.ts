import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import type { RepoSlice } from '@/store/repos/repo-state'
import { isSameRepoRow } from '@/store/repos/repo-host-identity'
import { notifyProjectMoveFailed } from '@/store/project-groups/project-move-failure-toast'
import { translate } from '@/i18n/i18n'

export type MoveProjectToGroup = (
  project: Repo,
  groupId: string | null,
  order: number | undefined,
  options: { errorFeedback: 'toast' | 'silent' }
) => Promise<boolean>

export type ProjectTwinRestoreStore = Pick<RepoSlice, 'repos' | 'moveProjectToGroup' | 'updateRepo'>

/**
 * Puts back every twin whose live row a move changed and still holds that move's result, so a newer
 * move from this client wins. Resolves per twin.
 */
export function restoreProjectTwins(
  twins: readonly Repo[],
  moved: {
    groupId: string | null
    order?: number
    /** Per twin, whether its move saved; a refused one may have landed ungrouped (#13699). */
    saved?: readonly boolean[]
  },
  getState: () => ProjectTwinRestoreStore
): Promise<boolean[]> {
  return Promise.all(
    twins.map(async (twin, index) => {
      const live = getState().repos.find((repo) => isSameRepoRow(repo, twin))
      const landedGroupId = moved.saved?.[index] === false ? null : moved.groupId
      if (
        !live ||
        (live.projectGroupId ?? null) !== landedGroupId ||
        (moved.order !== undefined && live.projectGroupOrder !== moved.order) ||
        ((twin.projectGroupId ?? null) === landedGroupId &&
          live.projectGroupOrder === twin.projectGroupOrder)
      ) {
        return true
      }
      const order = twin.projectGroupOrder
      const restored = await getState()
        .moveProjectToGroup(twin, twin.projectGroupId ?? null, order, { errorFeedback: 'silent' })
        .catch(() => false)
      // Why: the host appends a missing rank, so an unranked twin needs it cleared again; the row
      // read right after the restore holds that rank unless a newer move replaced the row.
      const applied = getState().repos.find((repo) => isSameRepoRow(repo, twin))
      if (
        restored &&
        order === undefined &&
        applied?.projectGroupOrder !== undefined &&
        (applied.projectGroupId ?? null) === (twin.projectGroupId ?? null)
      ) {
        const cleared = await getState()
          .updateRepo(
            twin.id,
            { projectGroupOrder: null },
            { hostId: getRepoExecutionHostId(twin), expectedRepo: applied }
          )
          .catch(() => false)
        if (!cleared) {
          console.warn('[sidebar] restored project kept an appended group rank', twin.id)
        }
      }
      return restored
    })
  )
}

/** Shows the move failure, saying so when a restore failed and the project may be split. */
export function notifyProjectTwinMoveFailed(restored: readonly boolean[]): void {
  notifyProjectMoveFailed(
    restored.every(Boolean)
      ? undefined
      : translate(
          'auto.store.slices.repos.moveProjectSplitAcrossGroups',
          'This project may now be split across groups. Drag it again to put it back together.'
        )
  )
}

/**
 * Moves every host twin of a project header to one group, or none. Each host saves on its own, so if
 * any refuses, the changed twins go back: a half-moved project would show as two headers.
 */
export async function moveProjectTwinsTogether(args: {
  twins: readonly Repo[]
  groupId: string | null
  order?: number
  move: MoveProjectToGroup
  getState: () => ProjectTwinRestoreStore
}): Promise<boolean> {
  const { twins, groupId, order } = args
  // A lone twin keeps the store's specific toast; several share one summary.
  const errorFeedback = twins.length > 1 ? 'silent' : 'toast'
  const saved = await Promise.all(
    twins.map((twin) => args.move(twin, groupId, order, { errorFeedback }).catch(() => false))
  )
  if (saved.every(Boolean)) {
    return true
  }
  const restored = await restoreProjectTwins(twins, { groupId, order, saved }, args.getState)
  if (twins.length > 1) {
    notifyProjectTwinMoveFailed(restored)
  }
  return false
}
