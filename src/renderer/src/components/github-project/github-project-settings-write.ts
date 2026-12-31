import { useAppStore } from '@/store/index'
import type { GitHubProjectSettings } from '#shared/github/projects/project-types'

export const EMPTY_PROJECT_SETTINGS: GitHubProjectSettings = {
  pinned: [],
  recent: [],
  lastViewByProject: {},
  activeProject: null
}

// The newest change, usable until the store shows any newer value: its own save, another window's or the phone's.
let unsaved: GitHubProjectSettings | null = null
let savedBefore: GitHubProjectSettings | undefined

/** Each save replaces all of these settings, so a change starts from the newest one, even while that is still saving. */
export async function updateGitHubProjectSettings(
  change: (previous: GitHubProjectSettings) => GitHubProjectSettings
): Promise<void> {
  const { settings, updateSettings } = useAppStore.getState()
  const saved = settings?.githubProjects
  const previous = (saved === savedBefore ? unsaved : null) ?? saved ?? EMPTY_PROJECT_SETTINGS
  const next = change(previous)
  if (next === previous) {
    return
  }
  unsaved = next
  savedBefore = saved
  await updateSettings({ githubProjects: next })
}
