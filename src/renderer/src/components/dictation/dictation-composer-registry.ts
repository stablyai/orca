/** Each returns whether the text landed; `scopeKey` is where the draft is now, if it moved. */
export type ComposerInsert = (text: string, scopeKey?: string) => boolean

type RegisteredComposerTarget = {
  insert: ComposerInsert
  scopeKey?: string
}

/** Where a dictation's words go; `scopeKey` follows the draft, and `discarded` means it is gone. */
export type DictationComposerTarget = RegisteredComposerTarget & {
  kind: 'composer'
  root: HTMLElement
  discarded?: true
  /** A voice call takes its own words from here instead of the draft. */
  collect?: (text: string) => void
}

const composerTargets = new WeakMap<HTMLElement, RegisteredComposerTarget>()
const composerElementsByScope = new Map<string, HTMLElement>()
const composerTargetListeners = new Set<() => void>()
// Weak, so it lasts only as long as the one running dictation holds its target.
let followedTarget: WeakRef<DictationComposerTarget> | null = null
let notifyQueued = false

function notifyComposerTargetListeners(): void {
  if (composerTargetListeners.size === 0 || notifyQueued) {
    return
  }
  notifyQueued = true
  // One commit can unmount a composer and reveal its replacement; listeners measure the settled layout.
  queueMicrotask(() => {
    notifyQueued = false
    for (const listener of composerTargetListeners) {
      listener()
    }
  })
}

export function followDictationDraft(target: DictationComposerTarget): void {
  followedTarget = new WeakRef(target)
}

/** The draft under `from` is now under `to`, or was discarded (null). */
export function moveDictationDraft(from: string, to: string | null): void {
  const target = followedTarget?.deref()
  if (target?.scopeKey !== from) {
    return
  }
  if (to === null) {
    target.discarded = true
  } else {
    target.scopeKey = to
  }
  notifyComposerTargetListeners()
}

export function insertIntoDictationComposer(
  target: DictationComposerTarget,
  text: string
): boolean {
  if (target.discarded) {
    return false
  }
  const shown = target.scopeKey ? getDictationComposerElement(target.scopeKey) : null
  const { insert } = (shown && composerTargets.get(shown)) ?? target
  return insert(text, target.scopeKey)
}

export function getDictationComposerTarget(
  root: HTMLElement
): RegisteredComposerTarget | undefined {
  return composerTargets.get(root)
}

export function focusedDictationComposer() {
  for (let root = document.activeElement; root; root = root.parentElement) {
    if (root instanceof HTMLElement) {
      const target = getDictationComposerTarget(root)
      if (target) {
        return { kind: 'composer' as const, ...target, root }
      }
    }
  }
  return null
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
