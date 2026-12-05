import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import {
  ignoresSharedSetupScripts,
  type SetupScriptPromptInspection
} from '@/runtime/repo-hooks/setup-script-prompt'
import { findRepoForHost } from '@/store/repos/repo-host-identity'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'

export type SetupScriptPromptState = SetupScriptPromptInspection & {
  repoHostIdentity: string
}

/** The user's edit of a detected setup command, kept apart so re-inspection cannot overwrite it. */
export type SetupScriptDraftEdit = {
  repoHostIdentity: string
  draft: string
}

export type LastVisibleSetupScriptPrompt = {
  state: SetupScriptPromptState
}

export function findSetupScriptPromptRepo(input: {
  repos: readonly Repo[]
  activeRepoId: string | null
  activeWorktree: Pick<Worktree, 'hostId' | 'repoId' | 'runtimeOwnerEnvironmentId'> | null
  settings: Pick<GlobalSettings, 'activeRuntimeEnvironmentId'> | null
}): Repo | null {
  const { activeRepoId, activeWorktree, repos, settings } = input
  if (!activeRepoId) {
    return null
  }
  // Why: runtime-relayed SSH worktrees expose their transport host separately from the repo catalog owner.
  const runtimeOwnerEnvironmentId = activeWorktree?.runtimeOwnerEnvironmentId?.trim()
  const activeWorktreeHostId =
    activeWorktree?.repoId === activeRepoId
      ? runtimeOwnerEnvironmentId
        ? toRuntimeExecutionHostId(runtimeOwnerEnvironmentId)
        : activeWorktree.hostId
      : undefined
  return findRepoForHost(repos, activeRepoId, {
    settings,
    ...(activeWorktreeHostId ? { hostId: activeWorktreeHostId } : {})
  })
}

export function markSetupScriptPromptSaved(
  current: SetupScriptPromptState | null,
  savedRepoHostIdentity: string
): SetupScriptPromptState | null {
  return current?.repoHostIdentity === savedRepoHostIdentity && current.status === 'ok'
    ? { ...current, hasEffectiveSetup: true }
    : current
}

export function getRenderedSetupScriptPromptState(input: {
  promptState: SetupScriptPromptState | null
  activeRepoId: string
  activeRepoHostIdentity: string
  lastVisiblePrompt: LastVisibleSetupScriptPrompt | null
}): SetupScriptPromptState | null {
  const { activeRepoHostIdentity, activeRepoId, lastVisiblePrompt, promptState } = input
  if (
    promptState?.repoId === activeRepoId &&
    promptState.repoHostIdentity === activeRepoHostIdentity
  ) {
    return promptState
  }
  return !promptState && lastVisiblePrompt?.state.repoHostIdentity === activeRepoHostIdentity
    ? lastVisiblePrompt.state
    : null
}

export function isSharedSetupIgnored(state: SetupScriptPromptState, repo: Repo): boolean {
  return state.status === 'ok' && state.candidate === null && ignoresSharedSetupScripts(repo)
}

// The card only appears when it has something to offer: a retry, a detected command, or a local-only warning.
export function isSetupScriptPromptActionable(state: SetupScriptPromptState, repo: Repo): boolean {
  if (state.status === 'error') {
    return true
  }
  return (
    state.status === 'ok' &&
    !state.hasEffectiveSetup &&
    (state.candidate !== null || isSharedSetupIgnored(state, repo))
  )
}
