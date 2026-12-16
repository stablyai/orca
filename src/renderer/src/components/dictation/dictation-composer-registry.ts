/** Each returns whether the text landed. */
export type ComposerInsert = (text: string) => boolean

type RegisteredComposerTarget = {
  insert: ComposerInsert
  scopeKey?: string
}

const composerTargets = new WeakMap<HTMLElement, RegisteredComposerTarget>()
const composerElementsByScope = new Map<string, HTMLElement>()
const composerTargetListeners = new Set<() => void>()

function notifyComposerTargetListeners(): void {
  for (const listener of composerTargetListeners) {
    listener()
  }
}

export function getDictationComposerTarget(
  root: HTMLElement
): RegisteredComposerTarget | undefined {
  return composerTargets.get(root)
}

export function getDictationComposerElement(scopeKey: string): HTMLElement | null {
  const element = composerElementsByScope.get(scopeKey)
  return element?.isConnected ? element : null
}

export function subscribeDictationComposerTargets(listener: () => void): () => void {
  composerTargetListeners.add(listener)
  return () => {
    composerTargetListeners.delete(listener)
  }
}

/** A late transcript lands in the composer's draft even after focus left its editor; the composer spaces it. */
export function registerDictationComposerTarget(
  root: HTMLElement,
  insert: ComposerInsert,
  scopeKey?: string
): () => void {
  const entry: RegisteredComposerTarget = { insert, scopeKey }
  composerTargets.set(root, entry)
  if (scopeKey) {
    composerElementsByScope.set(scopeKey, root)
  }
  notifyComposerTargetListeners()
  return () => {
    if (composerTargets.get(root) === entry) {
      composerTargets.delete(root)
    }
    if (scopeKey && composerElementsByScope.get(scopeKey) === root) {
      composerElementsByScope.delete(scopeKey)
    }
    notifyComposerTargetListeners()
  }
}
