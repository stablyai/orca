import { foldBitbucketSshProjectId } from '../../../shared/project/host-setup/bitbucket-host-fold'

type BindingKey = { projectId: string; name: string }

// Why: the file is read unvalidated, and a throw while reading it would read it as empty and drop every binding.
function foldProjectId(projectId: unknown): unknown {
  return typeof projectId === 'string' ? foldBitbucketSshProjectId(projectId) : projectId
}

/** Moves bindings to `nextProjectId`. A binding already saved there under the same name wins; the
 * older one is left as saved. */
function rekeyBindings<T extends BindingKey>(
  bindings: T[],
  nextProjectId: (projectId: unknown) => unknown
): T[] {
  const nextIds = bindings.map((entry) => nextProjectId(entry.projectId))
  if (nextIds.every((projectId, index) => projectId === bindings[index].projectId)) {
    return bindings
  }
  const taken = new Set(bindings.map((entry) => `${entry.projectId}\0${entry.name}`))
  return bindings.map((entry, index) => {
    const projectId = nextIds[index]
    const key = `${String(projectId)}\0${entry.name}`
    if (projectId === entry.projectId || typeof projectId !== 'string' || taken.has(key)) {
      return entry
    }
    taken.add(key)
    return { ...entry, projectId }
  })
}

/** Secret bindings saved under a git:ssh.bitbucket.org project follow it to git:bitbucket.org. */
export function foldBitbucketSshBindings<T extends BindingKey>(bindings: T[]): T[] {
  return rekeyBindings(bindings, foldProjectId)
}

/** Secret bindings follow their Project to its new ID after a Project ID succession. */
export function followRenamedProjectBindings<T extends BindingKey>(
  bindings: T[],
  remappedProjectIds: ReadonlyMap<string, string>
): T[] {
  return rekeyBindings(bindings, (projectId) =>
    typeof projectId === 'string' ? (remappedProjectIds.get(projectId) ?? projectId) : projectId
  )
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
