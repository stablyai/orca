import { useAppStore } from '@/store/index'
import { useIsCloudWorkspace } from '@/lib/orca-cloud/orca-cloud-workspace-store'
import { useCloudSetupPageRequest } from '@/lib/orca-cloud/cloud-setup-page-store'
import { selectWorktreeCreationSurfaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { useIsCloudRepoHost, useSetupScriptAsleepCloud } from '../use-setup-script-asleep-cloud'

/**
 * Orca Cloud never shows the setup-script nudge: a cloud workspace reports a setup script that
 * hasn't run in its own notice, and while a create is setting up, starting or stopped on a check the
 * card would flip between states under the start screen. An asleep or waking (or going to sleep,
 * or held read-only) cloud workspace can't be inspected either: the card waits instead of flashing
 * "Couldn't verify this repo's setup script" with Retry. A cloud workspace booted from an org
 * environment build already has its dependencies installed.
 */
export function useSetupScriptPromptCloudHidden(
  worktreeId: string | null | undefined,
  repo: Pick<Repo, 'connectionId' | 'executionHostId'> | null | undefined
): boolean {
  const asleepCloud = useSetupScriptAsleepCloud(worktreeId)
  const cloudWorkspace = useIsCloudWorkspace(worktreeId)
  const cloudRepo = useIsCloudRepoHost(repo ?? null)
  const creationShown = useAppStore(selectWorktreeCreationSurfaceShown)
  const cloudSetupOpen = useCloudSetupPageRequest() !== null
  const provisionedByEnvironmentBuild = useAppStore((s) =>
    worktreeId ? Boolean(s.ephemeralVmRuntimesByWorkspaceId[worktreeId]?.environmentBuildId) : false
  )
  return (
    asleepCloud ||
    cloudWorkspace ||
    cloudRepo ||
    creationShown ||
    cloudSetupOpen ||
    provisionedByEnvironmentBuild
  )
}
