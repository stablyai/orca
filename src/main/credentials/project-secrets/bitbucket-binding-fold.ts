import { foldLegacyRemoteProjectId } from '../../../shared/project/host-setup/legacy-remote-key-fold'

type BindingKey = { projectId: string; name: string }

// Why: the file is read unvalidated, and a throw while reading it would read it as empty and drop every binding.
function foldProjectId(projectId: unknown): unknown {
  return typeof projectId === 'string' ? foldLegacyRemoteProjectId(projectId) : projectId
}

/** Secret bindings saved under a project's legacy remote key follow it to today's id. A binding
 * already saved there under the same name wins; the older one is left as saved. */
export function foldLegacyRemoteBindings<T extends BindingKey>(bindings: T[]): T[] {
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

/** Split off what deleting `name` from `projectId` removes. That includes a
 * legacy-key binding the deleted one shadowed, which the next read would otherwise promote. */
export function takeBindingWithShadows<T extends BindingKey>(
  bindings: T[],
  projectId: string,
  name: string
): { removed: T[]; kept: T[]; foldedProjectId: string } {
  const foldedProjectId = foldLegacyRemoteProjectId(projectId)
  const removed: T[] = []
  const kept: T[] = []
  for (const entry of bindings) {
    const matches = entry.name === name && foldProjectId(entry.projectId) === foldedProjectId
    ;(matches ? removed : kept).push(entry)
  }
  return { removed, kept, foldedProjectId }
}
