import { foldBitbucketSshProjectId } from '../../../shared/project/host-setup/bitbucket-host-fold'

type BindingKey = { projectId: string; name: string }

// Why: the file is read unvalidated, and a throw while reading it would read it as empty and drop every binding.
function foldProjectId(projectId: unknown): unknown {
  return typeof projectId === 'string' ? foldBitbucketSshProjectId(projectId) : projectId
}

/** Secret bindings saved under a git:ssh.bitbucket.org project follow it to git:bitbucket.org. A
 * binding already saved there under the same name wins; the older one is left as saved. */
export function foldBitbucketSshBindings<T extends BindingKey>(bindings: T[]): T[] {
  const folded = bindings.map((entry) => foldProjectId(entry.projectId))
  if (folded.every((projectId, index) => projectId === bindings[index].projectId)) {
    return bindings
  }
  const taken = new Set(bindings.map((entry) => `${entry.projectId}\0${entry.name}`))
  return bindings.map((entry, index) => {
    const projectId = folded[index]
    const key = `${String(projectId)}\0${entry.name}`
    if (projectId === entry.projectId || typeof projectId !== 'string' || taken.has(key)) {
      return entry
    }
    taken.add(key)
    return { ...entry, projectId }
  })
}

/** Split off what deleting `name` from `projectId` removes. That includes a git:ssh.bitbucket.org
 * binding the deleted one shadowed, which the next read would otherwise promote in its place. */
export function takeBindingWithShadows<T extends BindingKey>(
  bindings: T[],
  projectId: string,
  name: string
): { removed: T[]; kept: T[]; foldedProjectId: string } {
  const foldedProjectId = foldBitbucketSshProjectId(projectId)
  const removed: T[] = []
  const kept: T[] = []
  for (const entry of bindings) {
    const matches = entry.name === name && foldProjectId(entry.projectId) === foldedProjectId
    ;(matches ? removed : kept).push(entry)
  }
  return { removed, kept, foldedProjectId }
}
