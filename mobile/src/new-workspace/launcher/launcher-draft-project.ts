import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../src/shared/execution-host/execution-host'
import { getProjectIdentityKey } from '../../../../src/shared/project/host-setup/project-host-setup-projection'
import type { MobileWorkspaceRepo } from '../creation/forms/new-worktree-modal-types'

const GROUP = 'group:'
export type DraftGroup = { key: string; name: string }

export function draftGroup(group: DraftGroup): string {
  return GROUP + JSON.stringify(group)
}

export function readDraftGroup(project: string): DraftGroup | null {
  if (!project.startsWith(GROUP)) {
    return null
  }
  try {
    const value = JSON.parse(project.slice(GROUP.length))
    return typeof value?.key === 'string' && typeof value.name === 'string'
      ? { key: value.key, name: value.name }
      : null
  } catch {
    return null
  }
}

const CHECKOUT = 'checkout:'

export function draftCheckout(repo: MobileWorkspaceRepo): string {
  return CHECKOUT + JSON.stringify([getRepoExecutionHostId(repo), repo.id])
}

/** Null waits for the exact checkout. Undefined permits the normal project default. */
export function resolveDraftProject(
  repos: readonly MobileWorkspaceRepo[],
  project: string | null | undefined,
  exactOnly = false
): MobileWorkspaceRepo | null | undefined {
  if (!project) {
    return undefined
  }
  if (project.startsWith(CHECKOUT)) {
    return repos.find((repo) => draftCheckout(repo) === project) ?? null
  }
  if (exactOnly) {
    return undefined
  }
  return repos.find(
    (repo) =>
      getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID &&
      getProjectIdentityKey(repo) === project
  )
}
