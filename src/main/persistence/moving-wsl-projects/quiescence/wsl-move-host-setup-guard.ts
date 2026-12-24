import {
  findProjectHostSetup,
  type ProjectHostSetupTarget
} from '../../../../shared/project/host-setup/project-host-setup-target'
import {
  assertWslMoveProjectWritable,
  assertWslMoveReposWritable,
  isWslMoveSourceHost,
  type WslMoveProjectStore
} from './wsl-move-scope-guard'

type HostSetupStore = WslMoveProjectStore & {
  getProjects?: () => readonly { id: string; sourceRepoIds: readonly string[] }[]
  getProjectHostSetups?: () => readonly {
    id: string
    projectId: string
    hostId: string
    repoId: string
  }[]
}

/** Local host setups wait for moves of their project checkouts. */
export function assertWslMoveHostSetupWritable(
  store: HostSetupStore | undefined,
  setup: { projectId: string; hostId: string; repoId?: string }
): void {
  if (!isWslMoveSourceHost(setup.hostId)) {
    return
  }
  // A setup's own repo stays blocked after migration; shared project repos block only mid-move.
  if (setup.repoId) {
    assertWslMoveProjectWritable(store, { repoId: setup.repoId })
  }
  const project = store?.getProjects?.().find((entry) => entry.id === setup.projectId)
  assertWslMoveReposWritable(store, project?.sourceRepoIds ?? [])
}

/** Unknown setups defer to the store's not-found handling. */
export function assertWslMoveHostSetupIdWritable(
  store: HostSetupStore | undefined,
  target: ProjectHostSetupTarget
): void {
  const setup = findProjectHostSetup(store?.getProjectHostSetups?.() ?? [], target)
  if (setup) {
    assertWslMoveHostSetupWritable(store, setup)
  }
}
