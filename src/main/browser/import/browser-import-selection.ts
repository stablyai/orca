const selections = new WeakMap<Electron.WebContents, Map<string, () => void>>()

const pendingChoices = new WeakMap<Electron.WebContents, AbortController>()

function onDocumentChange(owner: Electron.WebContents, invalidate: () => void): () => void {
  owner.once('destroyed', invalidate)
  owner.once('render-process-gone', invalidate)
  owner.once('did-navigate', invalidate)
  return () => {
    owner.removeListener('destroyed', invalidate)
    owner.removeListener('render-process-gone', invalidate)
    owner.removeListener('did-navigate', invalidate)
  }
}

// Watch before opening a native picker. A new document can reuse the same WebContents.
export function beginImportChoice(owner: Electron.WebContents) {
  pendingChoices.get(owner)?.abort()
  const controller = new AbortController()
  pendingChoices.set(owner, controller)
  const unwatch = onDocumentChange(owner, () => controller.abort())
  return {
    signal: controller.signal,
    finish() {
      unwatch()
      if (pendingChoices.get(owner) === controller) {
        pendingChoices.delete(owner)
      }
    }
  }
}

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
    unwatch()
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
  const unwatch = onDocumentChange(owner, release)
  return release
}

export function releaseImportSelection(owner: Electron.WebContents, id: string): void {
  selections.get(owner)?.get(id)?.()
}
