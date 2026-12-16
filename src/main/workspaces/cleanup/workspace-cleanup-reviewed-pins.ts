import {
  buildRuntimeClientSettingsPatch,
  type RuntimeClientSettingsUpdate
} from '../../runtime/client/settings/runtime-client-settings-shape'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { splitWorktreeId } from '../../../shared/worktree/id'
import { hostWorktreeTarget } from '../../../shared/worktree/host-qualified-identity'
import {
  isRepoOnCatalogHost,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import {
  workspaceCleanupRulesEqual,
  WORKSPACE_CLEANUP_RULES_CHANGED,
  type WorkspaceCleanupRulesInput
} from '../../../shared/workspace-cleanup/workspace-cleanup-policy'

export type WorkspaceCleanupReviewedPinStore = Pick<RuntimeStore, 'getSettings'> &
  Partial<Pick<RuntimeStore, 'getRepos' | 'getWorktreeMetaForHost' | 'setWorktreeMeta'>>

/** No await between the policy fence and host-qualified metadata writes. Existing holds survive refusal. */
export function pinWorkspaceCleanupReviewedWorktrees(
  store: WorkspaceCleanupReviewedPinStore,
  ids: readonly string[] = [],
  expected?: WorkspaceCleanupRulesInput
): void {
  if (ids.length === 0) {
    return
  }
  if (
    !store.getSettings ||
    !store.getRepos ||
    !store.getWorktreeMetaForHost ||
    !store.setWorktreeMeta
  ) {
    throw new Error('Workspace protection is unavailable on this host.')
  }
  const getSettings = store.getSettings.bind(store)
  const assertCurrent = () => {
    if (
      expected === undefined ||
      !workspaceCleanupRulesEqual(getSettings().workspaceCleanupPolicy, expected)
    ) {
      throw new Error(WORKSPACE_CLEANUP_RULES_CHANGED)
    }
  }
  assertCurrent()
  const repos = store.getRepos().filter(isRepoOnCatalogHost)
  const targets = [...new Set(ids)].map((id) => {
    const parsed = splitWorktreeId(id)
    if (!parsed || !repos.some((repo) => repo.id === parsed.repoId)) {
      throw new Error('The workspace is not owned by this cleanup host.')
    }
    return hostWorktreeTarget({ id, hostId: LOCAL_EXECUTION_HOST_ID })
  })
  for (const target of targets) {
    assertCurrent()
    if (!store.getWorktreeMetaForHost(target.id, target.hostId)?.isPinned) {
      store.setWorktreeMeta(target, { isPinned: true })
    }
  }
}

export function buildWorkspaceCleanupReviewedSettingsPatch(
  store: WorkspaceCleanupReviewedPinStore,
  updates: RuntimeClientSettingsUpdate,
  platform: NodeJS.Platform
) {
  if (!store.getSettings) {
    throw new Error('runtime_unavailable')
  }
  pinWorkspaceCleanupReviewedWorktrees(
    store,
    updates.workspaceCleanupKeepWorktreeIds,
    updates.expectedWorkspaceCleanupPolicy
  )
  return buildRuntimeClientSettingsPatch(store.getSettings(), updates, platform)
}
