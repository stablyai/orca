const selections = new WeakMap<Electron.WebContents, Map<string, () => void>>()

// A selection belongs to the window and document that made it. Releasing any profile releases the folder.
export function retainImportSelection(
  owner: Electron.WebContents,
  ids: string[],
  dispose: () => void
): () => void {
  const registry = selections.get(owner) ?? new Map<string, () => void>()
  selections.set(owner, registry)
  const release = (): void => {
    clearTimeout(timer)
    owner.removeListener('destroyed', release)
    owner.removeListener('render-process-gone', release)
    owner.removeListener('did-navigate', release)
    for (const id of ids) {
      registry.delete(id)
    }
    dispose()
  }
  const timer = setTimeout(release, 10 * 60_000)
  timer.unref()
  for (const id of ids) {
    registry.set(id, release)
  }
  owner.once('destroyed', release)
  owner.once('render-process-gone', release)
  owner.once('did-navigate', release)
  return release
}

export function releaseImportSelection(owner: Electron.WebContents, id: string): void {
  selections.get(owner)?.get(id)?.()
}
