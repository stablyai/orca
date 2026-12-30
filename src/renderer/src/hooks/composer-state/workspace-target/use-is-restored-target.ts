import { useCallback, useState } from 'react'
import { getRepoExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import type { Repo } from '#shared/repository/repo-types'
import type { WorkspaceCreationTargetResolution } from '@/lib/workspace/creation/project-host-workspace-target'
import { sameExecutionHostId } from '@/lib/workspace/creation/project-host-workspace-target-legacy'
import type { ComposerGroups } from '../composer-groups'

/** Null while the host is not known yet. */
export type RepoOnHost = { repoId: string; hostId: ExecutionHostId | null }

/** A project group, or one checkout; null for what is not known yet. */
export type ComposerTarget = RepoOnHost & { groupId: string | null; setupId: string | null }

/** Hosts can share a repo id, so what belongs to a repo is only valid together with its host. */
export function isSameRepoOnHost(a: RepoOnHost, b: RepoOnHost): boolean {
  return (
    a.repoId === b.repoId && (!a.hostId || !b.hostId || sameExecutionHostId(a.hostId, b.hostId))
  )
}

/** What the opening data's choices were made for; null where there are none or it names no project. */
export function openedTarget({
  composerTargetStore,
  initialTargetState
}: Pick<ComposerGroups, 'composerTargetStore' | 'initialTargetState'>): ComposerTarget | null {
  const {
    initialChoices,
    initialProjectGroupId,
    initialRepoId,
    initialWorkspaceTarget,
    projectHostSetups
  } = composerTargetStore
  if (!initialChoices || !(initialProjectGroupId || initialRepoId)) {
    return null
  }
  const openedSetupId = initialWorkspaceTarget?.projectHostSetupId ?? null
  const resolved = initialTargetState.resolvedInitialWorkspaceTarget
  // Older data can list one checkout twice; the resolver then answers with its first row.
  const checkout =
    resolved.status === 'ready' &&
    projectHostSetups.some(({ id, repoId }) => id === openedSetupId && repoId === initialRepoId)
      ? resolved.target
      : null
  return {
    groupId: initialProjectGroupId ?? null,
    repoId: checkout?.repoId ?? initialRepoId ?? '',
    hostId: initialWorkspaceTarget?.hostId ?? null,
    setupId: checkout?.projectHostSetupId ?? openedSetupId
  }
}

export function currentTarget(
  group: Pick<ProjectGroup, 'id'> | null,
  repoId: string,
  repo: Repo | undefined,
  resolution: WorkspaceCreationTargetResolution
): ComposerTarget | null {
  if (!group && !repoId) {
    return null
  }
  return {
    groupId: group?.id ?? null,
    repoId,
    hostId: repo ? getRepoExecutionHostId(repo) : null,
    setupId: repo && resolution.status === 'ready' ? resolution.target.projectHostSetupId : null
  }
}

function isSameTarget(a: ComposerTarget, b: ComposerTarget): boolean {
  if (a.groupId || b.groupId) {
    return a.groupId === b.groupId
  }
  return isSameRepoOnHost(a, b) && (!a.setupId || !b.setupId || a.setupId === b.setupId)
}

type Followed = ComposerTarget | 'left' | null

/** The next state of a followed target: the first one found fills in what the opening data left out. */
function follow(followed: Followed, current: ComposerTarget | null): Followed {
  if (followed === 'left' || !current) {
    return followed
  }
  if (!followed) {
    return current.groupId || current.hostId ? current : null
  }
  if (!isSameTarget(followed, current)) {
    return 'left'
  }
  const hostId = followed.hostId ?? current.hostId
  const setupId = followed.setupId ?? current.setupId
  return hostId === followed.hostId && setupId === followed.setupId
    ? followed
    : { ...followed, hostId, setupId }
}

/**
 * The only place that decides whether restored choices still belong to the form's target. Once that
 * is another one they are gone for good, however it changed; a target still loading keeps them.
 * A new form has nothing restored: what it was opened for applies again on its first target.
 */
export function useRestoredTarget(
  opened: ComposerTarget | null,
  current: ComposerTarget | null,
  isNewForm: boolean
) {
  const [choices, setChoices] = useState<Followed>(opened)
  const [startPoint, setStartPoint] = useState<Followed>(opened)
  const nextChoices = follow(choices, current)
  const nextStartPoint = follow(startPoint, current)
  if (nextChoices !== choices && !(isNewForm && nextChoices === 'left')) {
    setChoices(nextChoices)
  }
  if (nextStartPoint !== startPoint) {
    setStartPoint(nextStartPoint)
  }
  /** Run on moves the same project to another host, and its start point goes along. */
  const moveStartPoint = useCallback(
    ({ repoId, hostId }: RepoOnHost): void =>
      setStartPoint((followed) =>
        followed === 'left' ? followed : { groupId: null, repoId, hostId, setupId: null }
      ),
    []
  )
  return {
    isRestoredTarget: nextChoices !== 'left',
    isRestoredStartPoint: nextStartPoint !== 'left',
    moveStartPoint
  }
}

/** State that starts as it was restored, and as in a new form once the restored target is left. */
export function useRestoredState<T>(
  restored: T | undefined,
  fresh: T,
  isRestored: boolean
): [T, (value: T) => void] {
  const [initial] = useState({ restored, fresh })
  const [chosen, setChosen] = useState<{ value: T } | null>(null)
  const choose = useCallback(
    (value: T): void =>
      setChosen((current) => (current && Object.is(current.value, value) ? current : { value })),
    []
  )
  if (chosen) {
    return [chosen.value, choose]
  }
  return [isRestored && initial.restored !== undefined ? initial.restored : initial.fresh, choose]
}
