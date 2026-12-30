/** Each returns whether the text landed; `scopeKey` is where the draft is now, if it moved. */
export type ComposerInsert = (text: string, scopeKey?: string) => boolean

/** One open question's claim on a dictation. Once it ends, words and a waiting submit aimed at it are dropped. */
export type DictationAnswer = {
  live: boolean
  recording: boolean
  /** Whether the waiting press sends the whole answer, rather than opening another question. */
  submits?: () => boolean
  focus: () => void
}

type RegisteredComposerTarget = {
  insert: ComposerInsert
  scopeKey?: string
  answer?: DictationAnswer
}

/** Where a dictation's words go; `scopeKey` follows the draft, and `discarded` means it is gone. */
export type DictationComposerTarget = RegisteredComposerTarget & {
  kind: 'composer'
  root: HTMLElement
  discarded?: true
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
  if (target.discarded || target.answer?.live === false) {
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
  scopeKey?: string,
  focusAnswer?: () => void
): () => void {
  const answer = focusAnswer && newDictationAnswer(focusAnswer)
  const entry: RegisteredComposerTarget = { insert, scopeKey, answer }
  composerTargets.set(root, entry)
  if (scopeKey) {
    composerElementsByScope.set(scopeKey, root)
  }
  notifyComposerTargetListeners()
  return () => {
    if (entry.answer) {
      entry.answer.live = false
    }
    if (composerTargets.get(root) === entry) {
      composerTargets.delete(root)
    }
    if (scopeKey && composerElementsByScope.get(scopeKey) === root) {
      composerElementsByScope.delete(scopeKey)
    }
    notifyComposerTargetListeners()
  }
}

function newDictationAnswer(focus: () => void): DictationAnswer {
  return { live: true, recording: true, focus }
}

export function dictationAnswerIn(root: HTMLElement | null): DictationAnswer | undefined {
  return root ? composerTargets.get(root)?.answer : undefined
}

/** The question was left, answered or dismissed: a later dictation gets a fresh claim. */
export function retireDictationAnswer(root: HTMLElement | null): void {
  const entry = root && composerTargets.get(root)
  if (entry?.answer) {
    entry.answer.live = false
    entry.answer = newDictationAnswer(entry.answer.focus)
    notifyComposerTargetListeners()
  }
}

/** The question was folded: recording stops, and its last words still land. */
export function pauseDictationAnswer(root: HTMLElement | null): void {
  const answer = dictationAnswerIn(root)
  if (answer) {
    answer.recording = false
    notifyComposerTargetListeners()
  }
}

/** Whether a recording aimed at an answer should end; false for every other kind of target. */
export function dictationAnswerStopped(
  target: { kind: string; answer?: DictationAnswer } | null | undefined
): boolean {
  return target?.answer !== undefined && !(target.answer.live && target.answer.recording)
}
