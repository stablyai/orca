import {
  githubProjectIdentityKey,
  type GitHubProjectIdentity
} from '#shared/github/projects/project-identity'

type ProjectActivity = {
  users: number
  revision: number
  pending: Set<Promise<void>>
}

export function createProjectFieldWriteActivity() {
  const projects = new Map<string, ProjectActivity>()

  function retain(sourceScope: string, project: GitHubProjectIdentity) {
    const key = JSON.stringify([sourceScope, githubProjectIdentityKey(project)])
    const activity = projects.get(key) ?? {
      users: 0,
      revision: 0,
      pending: new Set<Promise<void>>()
    }
    projects.set(key, activity)
    activity.users++
    return {
      activity,
      release: () => {
        if (--activity.users === 0) {
          projects.delete(key)
        }
      }
    }
  }

  function beginWrite(sourceScope: string, project: GitHubProjectIdentity) {
    const { activity, release } = retain(sourceScope, project)
    const settled = Promise.withResolvers<void>()
    activity.revision++
    activity.pending.add(settled.promise)
    return () => {
      activity.pending.delete(settled.promise)
      settled.resolve()
      release()
    }
  }

  return { retain, beginWrite }
}
