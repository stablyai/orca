import {
  githubProjectIdentityKey,
  type GitHubProjectIdentity
} from '#shared/github/projects/project-identity'

// Settings reject a title on saved projects, so it is kept per device.
const storageKey = (project: GitHubProjectIdentity): string =>
  `orca.githubProject.title:${githubProjectIdentityKey(project)}`

export function loadProjectTitle(project: GitHubProjectIdentity): string | null {
  try {
    return window.localStorage.getItem(storageKey(project))
  } catch {
    return null
  }
}

export function saveProjectTitle(project: GitHubProjectIdentity & { title: string }): void {
  if (!project.title) {
    return
  }
  try {
    window.localStorage.setItem(storageKey(project), project.title)
  } catch {
    // localStorage may be disabled or full; the row keeps showing "#number".
  }
}
