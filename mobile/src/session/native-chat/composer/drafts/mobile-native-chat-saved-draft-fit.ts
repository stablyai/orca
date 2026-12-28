import {
  isPathCleared,
  rekeyMovedDrafts,
  rekeyMovedEntries,
  type ClearedTextSnapshot
} from './mobile-native-chat-persisted-draft-tracker'
import {
  isSavedDraftKept,
  parseSavedDrafts,
  savedDraftsValue,
  type MobileNativeChatSavedDraft
} from './mobile-native-chat-saved-drafts'

const draftContentKey = ({ sessionId: _sessionId, ...rest }: MobileNativeChatSavedDraft): string =>
  JSON.stringify(rest)

function retainStillPresent<T>(
  previous: readonly T[],
  current: readonly T[],
  keyOf: (item: T) => string
): T[] {
  if (previous.length === 0 || current.length === 0) {
    return []
  }
  const remaining = new Map<string, number>()
  for (const item of current) {
    const key = keyOf(item)
    remaining.set(key, (remaining.get(key) ?? 0) + 1)
  }
  const kept: T[] = []
  for (const item of previous) {
    const key = keyOf(item)
    const count = remaining.get(key) ?? 0
    if (count > 0) {
      remaining.set(key, count - 1)
      kept.push(item)
    }
  }
  return kept
}

// Keep the last confirmed draft as fallback without resurrecting cleared text or settled sends.
function fallbackSavedDraft(
  previous: MobileNativeChatSavedDraft,
  current: MobileNativeChatSavedDraft,
  textCleared: boolean
): MobileNativeChatSavedDraft | null {
  const text = current.text === '' || textCleared ? '' : previous.text
  const skills =
    text === '' ? [] : retainStillPresent(previous.skills, current.skills, JSON.stringify)
  const originSkillName = previous.skillOrigin?.slice(1)
  const originSkillDropped =
    originSkillName !== undefined &&
    previous.skills.some((skill) => skill.name === originSkillName) &&
    !skills.some((skill) => skill.name === originSkillName)
  const skillOrigin =
    text === '' || originSkillDropped || current.skillOrigin !== previous.skillOrigin
      ? undefined
      : previous.skillOrigin
  const images = retainStillPresent(previous.images, current.images, (image) => image.path)
  const files = retainStillPresent(previous.files, current.files, JSON.stringify)
  const inFlight = retainStillPresent(previous.inFlight, current.inFlight, (send) => send.id)
  const queued = retainStillPresent(previous.queued ?? [], current.queued ?? [], JSON.stringify)
  const targetSelection =
    current.targetSelection !== undefined ? previous.targetSelection : undefined
  const unconfirmedPost =
    text !== '' &&
    previous.unconfirmedPost !== undefined &&
    current.unconfirmedPost?.id === previous.unconfirmedPost.id
      ? previous.unconfirmedPost
      : undefined
  const candidate: MobileNativeChatSavedDraft = {
    ...(previous.sessionId !== undefined ? { sessionId: previous.sessionId } : {}),
    text,
    skills,
    skillOrigin,
    images,
    files,
    inFlight,
    queued,
    ...(targetSelection ? { targetSelection } : {}),
    ...(unconfirmedPost ? { unconfirmedPost } : {})
  }
  return isSavedDraftKept(candidate) ? candidate : null
}

export function remainingUnmigratedLegacyDrafts(
  unmigratedLegacy: ReadonlyMap<string, MobileNativeChatSavedDraft>,
  movedTabs: ReadonlyMap<string, string>,
  value: unknown,
  kept: ReadonlyMap<string, MobileNativeChatSavedDraft>,
  clearedText?: ClearedTextSnapshot
): Map<string, MobileNativeChatSavedDraft> {
  const liveDrafts = rekeyMovedDrafts(movedTabs, parseSavedDrafts(value))
  const keptDrafts = rekeyMovedDrafts(movedTabs, kept)
  const remaining = new Map<string, MobileNativeChatSavedDraft>()
  for (const [target, { sourceTabId, draft: legacyDraft }] of rekeyMovedEntries(
    movedTabs,
    unmigratedLegacy
  )) {
    const current = liveDrafts.get(target)
    if (current === undefined || keptDrafts.has(target)) {
      continue
    }
    if (
      legacyDraft.text === current.text &&
      draftContentKey(legacyDraft) === draftContentKey(current)
    ) {
      remaining.set(target, legacyDraft)
    } else {
      const wasCleared =
        clearedText !== undefined &&
        isPathCleared(
          sourceTabId,
          clearedText.movedTabs,
          clearedText.movedAtClearSeq,
          clearedText.clearedTextAt
        )
      const fallback = fallbackSavedDraft(legacyDraft, current, wasCleared)
      if (fallback !== null) {
        remaining.set(target, fallback)
      }
    }
  }
  return remaining
}

type ModifiedEntry = {
  tabId: string
  draft: MobileNativeChatSavedDraft
  serialized: string
  size: number
  fromPersisted: boolean
}

type CategorizedDrafts = {
  untouched: [string, MobileNativeChatSavedDraft][]
  untouchedLegacy: [string, MobileNativeChatSavedDraft][]
  modifiedPersistedFallbacks: [string, MobileNativeChatSavedDraft][]
  modifiedLegacyFallbacks: [string, MobileNativeChatSavedDraft][]
  shrunkModified: ModifiedEntry[]
  expandedModified: ModifiedEntry[]
  added: { tabId: string; draft: MobileNativeChatSavedDraft; size: number }[]
}

function categorizeDraftsForFit(
  drafts: ReadonlyMap<string, MobileNativeChatSavedDraft>,
  persisted?: ReadonlyMap<string, MobileNativeChatSavedDraft>,
  unmigratedLegacy?: ReadonlyMap<string, MobileNativeChatSavedDraft>,
  clearedText?: ReadonlySet<string>
): CategorizedDrafts {
  const untouched: [string, MobileNativeChatSavedDraft][] = []
  const untouchedLegacy: [string, MobileNativeChatSavedDraft][] = []
  const modifiedPersistedFallbacks: [string, MobileNativeChatSavedDraft][] = []
  const modifiedLegacyFallbacks: [string, MobileNativeChatSavedDraft][] = []
  const shrunkModified: ModifiedEntry[] = []
  const expandedModified: ModifiedEntry[] = []
  const added: CategorizedDrafts['added'] = []
  for (const [tabId, draft] of drafts) {
    const serialized = draftContentKey(draft)
    const previous = persisted?.get(tabId)
    const legacy = previous === undefined ? unmigratedLegacy?.get(tabId) : undefined
    if (
      previous !== undefined &&
      previous.text === draft.text &&
      draftContentKey(previous) === serialized
    ) {
      untouched.push([tabId, draft])
    } else if (
      legacy !== undefined &&
      legacy.text === draft.text &&
      draftContentKey(legacy) === serialized
    ) {
      untouchedLegacy.push([tabId, draft])
    } else if (previous !== undefined || legacy !== undefined) {
      const prior = previous ?? legacy!
      const fallback = fallbackSavedDraft(prior, draft, clearedText?.has(tabId) ?? false)
      const fallbackSize = fallback ? draftContentKey(fallback).length : 0
      if (fallback !== null) {
        if (previous !== undefined) {
          modifiedPersistedFallbacks.push([tabId, fallback])
        } else {
          modifiedLegacyFallbacks.push([tabId, fallback])
        }
      }
      const entry = {
        tabId,
        draft,
        serialized,
        size: serialized.length,
        fromPersisted: previous !== undefined
      }
      if (fallbackSize > 0 && entry.size <= fallbackSize) {
        shrunkModified.push(entry)
      } else {
        expandedModified.push(entry)
      }
    } else {
      added.push({ tabId, draft, size: serialized.length })
    }
  }
  shrunkModified.sort((a, b) => a.size - b.size)
  expandedModified.sort((a, b) => a.size - b.size)
  added.sort((a, b) => a.size - b.size)
  return {
    untouched,
    untouchedLegacy,
    modifiedPersistedFallbacks,
    modifiedLegacyFallbacks,
    shrunkModified,
    expandedModified,
    added
  }
}

export type FitSavedDraftsContext = {
  persisted?: ReadonlyMap<string, MobileNativeChatSavedDraft>
  unmigratedLegacy?: ReadonlyMap<string, MobileNativeChatSavedDraft>
  clearedText?: ReadonlySet<string>
}

// Drafts that would push the value past its cap stay in memory, so a refused write never leaves sent text stored.
export function fitSavedDrafts<Encoded>(
  value: unknown,
  encode: (value: unknown) => Encoded,
  fits: (encoded: Encoded) => boolean,
  omittedText: Set<string>,
  context: FitSavedDraftsContext = {}
): { encoded: Encoded; kept: Map<string, MobileNativeChatSavedDraft> } {
  const { persisted, unmigratedLegacy, clearedText } = context
  omittedText.clear()
  const drafts = parseSavedDrafts(value)
  const whole = encode(savedDraftsValue(drafts))
  if (drafts.size === 0 || fits(whole)) {
    return { encoded: whole, kept: drafts }
  }
  const {
    untouched,
    untouchedLegacy,
    modifiedPersistedFallbacks,
    modifiedLegacyFallbacks,
    shrunkModified,
    expandedModified,
    added
  } = categorizeDraftsForFit(drafts, persisted, unmigratedLegacy, clearedText)
  const kept = new Map<string, MobileNativeChatSavedDraft>()
  let fitted = encode(null)

  const tryKeep = (tabId: string, draft: MobileNativeChatSavedDraft): boolean => {
    const previous = kept.get(tabId)
    kept.set(tabId, draft)
    const candidate = encode(savedDraftsValue(kept))
    if (fits(candidate)) {
      fitted = candidate
      return true
    }
    if (previous !== undefined) {
      kept.set(tabId, previous)
    } else {
      kept.delete(tabId)
    }
    return false
  }

  const upgradeModified = (list: ModifiedEntry[], mode: 'kept' | 'unkept' | 'all'): boolean => {
    let changed = false
    for (const { tabId, draft, serialized } of list) {
      const currentKept = kept.get(tabId)
      if (
        (mode === 'kept' && currentKept === undefined) ||
        (mode === 'unkept' && currentKept !== undefined)
      ) {
        continue
      }
      if (
        currentKept !== undefined &&
        currentKept.sessionId === draft.sessionId &&
        draftContentKey(currentKept) === serialized
      ) {
        continue
      }
      if (tryKeep(tabId, draft)) {
        changed = true
      }
    }
    return changed
  }

  const retrySkipped = (list: [string, MobileNativeChatSavedDraft][]): void => {
    for (const [tabId, draft] of list) {
      if (!kept.has(tabId)) {
        tryKeep(tabId, draft)
      }
    }
  }

  for (const [tabId, draft] of untouched) {
    tryKeep(tabId, draft)
  }
  const skippedPersistedFallbacks: [string, MobileNativeChatSavedDraft][] = []
  for (const [tabId, fallback] of modifiedPersistedFallbacks) {
    if (!tryKeep(tabId, fallback)) {
      skippedPersistedFallbacks.push([tabId, fallback])
    }
  }
  const shrunkPersisted = shrunkModified.filter((entry) => entry.fromPersisted)
  // Free space from shrunk persisted drafts before fitting unmigrated legacy drafts.
  while (upgradeModified(shrunkPersisted, 'kept')) {
    retrySkipped(skippedPersistedFallbacks)
  }
  upgradeModified(shrunkPersisted, 'unkept')
  const skippedLegacy: [string, MobileNativeChatSavedDraft][] = []
  for (const [tabId, draft] of untouchedLegacy) {
    if (!tryKeep(tabId, draft)) {
      skippedLegacy.push([tabId, draft])
    }
  }
  for (const [tabId, fallback] of modifiedLegacyFallbacks) {
    if (!tryKeep(tabId, fallback)) {
      skippedLegacy.push([tabId, fallback])
    }
  }
  while (upgradeModified(shrunkModified, 'kept')) {
    retrySkipped(skippedPersistedFallbacks)
    retrySkipped(skippedLegacy)
  }
  upgradeModified(shrunkModified, 'unkept')
  upgradeModified(expandedModified, 'all')
  for (const { tabId, draft } of added) {
    tryKeep(tabId, draft)
  }
  for (const [tabId, draft] of drafts) {
    if (draft.text && kept.get(tabId)?.text !== draft.text) {
      omittedText.add(tabId)
    }
  }
  return { encoded: fitted, kept }
}
