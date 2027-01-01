import type { GitHubProjectSettings } from '#shared/github/projects/project-types'

export type GitHubProjectSettingsWriter = {
  enqueue: (
    buildNextSettings: (previous: GitHubProjectSettings) => GitHubProjectSettings | null
  ) => Promise<void>
}

export function omitViewOrderFromGitHubProjectSettings(
  settings: GitHubProjectSettings
): Omit<GitHubProjectSettings, 'viewOrderByProject'> {
  const { viewOrderByProject: _omittedViewOrder, ...withoutViewOrder } = settings
  return withoutViewOrder
}

/** Serializes async githubProjects writes so overlapping view switches and tab reorders cannot clobber each other. */
export function createSerializedGitHubProjectSettingsWriter({
  readCurrent,
  writeSettings
}: {
  readCurrent: () => GitHubProjectSettings
  writeSettings: (next: GitHubProjectSettings) => Promise<void>
}): GitHubProjectSettingsWriter {
  let tail: Promise<void> = Promise.resolve()

  return {
    enqueue(buildNextSettings) {
      const run = tail.then(async () => {
        const next = buildNextSettings(readCurrent())
        if (!next) {
          return
        }
        await writeSettings(next)
      })
      tail = run.catch(() => undefined)
      return run
    }
  }
}
