export type FreedForkParents = {
  base: string | null
  attachedParent: string | null
}

export type CodexRolloutForkLinks = {
  link(
    rolloutId: string,
    base: string | null,
    attachedTo?: string | null,
    threadId?: string | null
  ): void
  isReferenced(rolloutId: string): boolean
  hasAttachedChild(threadId: string): boolean
  /** Drops a deleted rollout; returns any parent that just lost its last child. */
  forget(rolloutId: string, threadId?: string | null): FreedForkParents
}

/** Tracks direct `history_base` and `attached_thread` edges between rollouts. */
export function createCodexRolloutForkLinks(): CodexRolloutForkLinks {
  const childrenByBase = new Map<string, Set<string>>()
  const baseByChild = new Map<string, string>()
  const attachedByParent = new Map<string, Set<string>>()
  const attachedParentByChild = new Map<string, string>()

  return {
    link: (rolloutId, base, attachedTo = null, threadId = null) => {
      if (base !== null && base !== rolloutId) {
        baseByChild.set(rolloutId, base)
        const children = childrenByBase.get(base) ?? new Set<string>()
        children.add(rolloutId)
        childrenByBase.set(base, children)
      }
      const childKey = threadId ?? rolloutId
      if (attachedTo !== null && attachedTo !== childKey) {
        attachedParentByChild.set(rolloutId, attachedTo)
        const attached = attachedByParent.get(attachedTo) ?? new Set<string>()
        attached.add(rolloutId)
        attachedByParent.set(attachedTo, attached)
      }
    },
    isReferenced: (rolloutId) => (childrenByBase.get(rolloutId)?.size ?? 0) > 0,
    hasAttachedChild: (threadId) => (attachedByParent.get(threadId)?.size ?? 0) > 0,
    forget: (rolloutId) => {
      let freedBase: string | null = null
      const base = baseByChild.get(rolloutId)
      if (base) {
        baseByChild.delete(rolloutId)
        const children = childrenByBase.get(base)
        children?.delete(rolloutId)
        if (children?.size === 0) {
          childrenByBase.delete(base)
          freedBase = base
        }
      }
      let freedAttachedParent: string | null = null
      const attachedParent = attachedParentByChild.get(rolloutId)
      if (attachedParent) {
        attachedParentByChild.delete(rolloutId)
        const attached = attachedByParent.get(attachedParent)
        attached?.delete(rolloutId)
        if (attached?.size === 0) {
          attachedByParent.delete(attachedParent)
          freedAttachedParent = attachedParent
        }
      }
      return { base: freedBase, attachedParent: freedAttachedParent }
    }
  }
}
