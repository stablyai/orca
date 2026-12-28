import { getIndexedReposById } from '@/store/repos/repository-catalog-index'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import {
  ignoresSharedSetupScripts,
  type SetupScriptPromptInspection
} from '@/runtime/repo-hooks/setup-script-prompt'
import { getRepoHostIdentity } from '../../../../../shared/repository/repo-host-identity'
import { findRepoForHost, repoOwnsWorktreeHost } from '@/store/repos/repo-host-identity'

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
  const { activeRepoId, activeWorktree, settings } = input
  if (!activeRepoId) {
    return null
  }
  const repos = getIndexedReposById(input.repos, activeRepoId)
  if (
    activeWorktree?.repoId === activeRepoId &&
    (activeWorktree.hostId || activeWorktree.runtimeOwnerEnvironmentId)
  ) {
    const owner = repos.find((repo) => repoOwnsWorktreeHost(repo, activeWorktree))
    if (!owner) {
      return null
    }
    // Setup inspection and saves address a repo by host and id, without a nested SSH target.
    const key = getRepoHostIdentity(owner)
    return repos.some((repo) => repo !== owner && getRepoHostIdentity(repo) === key) ? null : owner
  }
  return findRepoForHost(repos, activeRepoId, { settings })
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

/** A setup script first matters once the repo has a worktree beyond its main checkout on this host. */
export function hasSecondWorktreeForRepo(
  worktrees:
    | readonly Pick<
        Worktree,
        'hostId' | 'isBare' | 'isMainWorktree' | 'runtimeOwnerEnvironmentId'
      >[]
    | undefined,
  repo: Repo
): boolean {
  // Why not a count of two: a bare repo's main entry is bare, so its first linked worktree already qualifies.
  return (
    worktrees?.some((wt) => !wt.isBare && !wt.isMainWorktree && repoOwnsWorktreeHost(repo, wt)) ??
    false
  )
}
