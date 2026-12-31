import { useAppStore } from '@/store/index'
import type { GitHubProjectSettings } from '#shared/github/projects/project-types'

export const EMPTY_PROJECT_SETTINGS: GitHubProjectSettings = {
  pinned: [],
  recent: [],
  lastViewByProject: {},
  activeProject: null
}

let unsaved: GitHubProjectSettings | null = null

/** Each save replaces all of these settings, so a change starts from the newest one, even while that is still saving. */
export async function updateGitHubProjectSettings(
  change: (previous: GitHubProjectSettings) => GitHubProjectSettings
): Promise<void> {
  const { settings, updateSettings } = useAppStore.getState()
  const previous = unsaved ?? settings?.githubProjects ?? EMPTY_PROJECT_SETTINGS
  const next = change(previous)
  if (next === previous) {
    return
  }
  unsaved = next
  await updateSettings({ githubProjects: next })
  if (unsaved === next) {
    unsaved = null
  }
}
