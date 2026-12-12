export type ProjectSecretBindingKey = { projectId: string; name: string }

/** Moves bindings to `nextProjectId`; one already saved there under the same name wins and the older
 * one stays as saved. Returns `bindings` itself when nothing moved, so callers can skip the write. */
export function rekeyProjectSecretBindings<T extends ProjectSecretBindingKey>(
  bindings: T[],
  nextProjectId: (projectId: unknown) => unknown
): T[] {
  const nextIds = bindings.map((entry) => nextProjectId(entry.projectId))
  if (nextIds.every((projectId, index) => projectId === bindings[index].projectId)) {
    return bindings
  }
  const taken = new Set(bindings.map((entry) => `${entry.projectId}\0${entry.name}`))
  let moved = false
  const rekeyed = bindings.map((entry, index) => {
    const projectId = nextIds[index]
    const key = `${String(projectId)}\0${entry.name}`
    if (projectId === entry.projectId || typeof projectId !== 'string' || taken.has(key)) {
      return entry
    }
    taken.add(key)
    moved = true
    return { ...entry, projectId }
  })
  return moved ? rekeyed : bindings
}

/** Secret bindings follow their Project to its new ID after a Project ID succession. */
export function followRenamedProjectBindings<T extends ProjectSecretBindingKey>(
  bindings: T[],
  remappedProjectIds: ReadonlyMap<string, string>
): T[] {
  return rekeyProjectSecretBindings(bindings, (projectId) =>
    typeof projectId === 'string' ? (remappedProjectIds.get(projectId) ?? projectId) : projectId
  )
}
