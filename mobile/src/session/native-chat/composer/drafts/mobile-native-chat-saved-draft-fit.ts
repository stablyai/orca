import { queuedEditTextForKeptImages } from '#shared/native-chat/input/queued-messages/queued-message-edit'
import { draftTextHash } from '../../../../drafts/durable-draft-rows'
import {
  isPathCleared,
  rekeyMovedDrafts,
  rekeyMovedEntries,
  type ClearedTextSnapshot
} from './mobile-native-chat-persisted-draft-tracker'
import { hasPrivateBody } from './mobile-native-chat-stored-body'
import {
  isSavedDraftKept,
  parseSavedDrafts,
  queuedWords,
  savedDraftsValue,
  unconfirmedPostImagesHash,
  type MobileNativeChatSavedDraft,
  type MobileNativeChatSavedImage
} from './mobile-native-chat-saved-drafts'

const draftContentKey = ({
  sessionId: _sessionId,
  closedAt: _closedAt,
  ...rest
}: MobileNativeChatSavedDraft): string => JSON.stringify(rest)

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

function isRetiredConfirmedPost(
  previous: MobileNativeChatSavedDraft,
  current: MobileNativeChatSavedDraft,
  retainedImages: readonly MobileNativeChatSavedImage[]
): boolean {
  const previousUnconfirmed = previous.unconfirmedPost
  if (
    previousUnconfirmed === undefined ||
    current.unconfirmedPost?.id === previousUnconfirmed.id ||
    unconfirmedPostImagesHash(previous.images) !== previousUnconfirmed.imagesHash ||
    unconfirmedPostImagesHash(retainedImages) !== previousUnconfirmed.imagesHash
  ) {
    return false
  }
  const previousTrimmed = previous.text.trim()
  return previousUnconfirmed.restoredHash
    ? draftTextHash(previousTrimmed) === previousUnconfirmed.restoredHash
    : previousTrimmed.length === previousUnconfirmed.textLength &&
        draftTextHash(previousTrimmed) === previousUnconfirmed.textHash
}

function unsentPrefixBeforeConfirmedPost(previous: MobileNativeChatSavedDraft): string {
  const returned = previous.unconfirmedPost
  if (!returned) {
    return ''
  }
  const kept = previous.text.trimEnd()
  if (kept.length < returned.textLength) {
    return ''
  }
  const before = kept.slice(0, kept.length - returned.textLength)
  const suffix = kept.slice(kept.length - returned.textLength)
  const words = before.trimEnd()
  const startsParagraph = words === '' || before.slice(words.length).includes('\n\n')
  return draftTextHash(suffix) === returned.textHash && startsParagraph ? words : ''
}

function retainStillPresentImages(
  previous: readonly MobileNativeChatSavedImage[],
  current: readonly MobileNativeChatSavedImage[]
): { images: MobileNativeChatSavedImage[]; retainedImageIds: string[] } {
  const images: MobileNativeChatSavedImage[] = []
  const retainedImageIds: string[] = []
  if (previous.length === 0 || current.length === 0) {
    return { images, retainedImageIds }
  }
  const remainingPaths = new Map<string, number>()
  for (const image of current) {
    remainingPaths.set(image.path, (remainingPaths.get(image.path) ?? 0) + 1)
  }
  for (let index = 0; index < previous.length; index += 1) {
    const image = previous[index]!
    const count = remainingPaths.get(image.path) ?? 0
    if (count > 0) {
      remainingPaths.set(image.path, count - 1)
      images.push(image)
      retainedImageIds.push(String(index))
    }
  }
  return { images, retainedImageIds }
}

// Keep the last confirmed draft as fallback without resurrecting cleared text, confirmed posts, or superseded targets.
function fallbackSavedDraft(
  previous: MobileNativeChatSavedDraft,
  current: MobileNativeChatSavedDraft,
  textCleared: boolean
): MobileNativeChatSavedDraft | null {
  const retained = retainStillPresentImages(previous.images, current.images)
  const retiredConfirmedPost = isRetiredConfirmedPost(previous, current, retained.images)
  const images = retiredConfirmedPost ? [] : retained.images
  const retainedImageIds = retiredConfirmedPost ? [] : retained.retainedImageIds
  const rawText =
    current.text === '' || textCleared
      ? ''
      : retiredConfirmedPost
        ? unsentPrefixBeforeConfirmedPost(previous)
        : previous.text
  const text =
    rawText !== '' && images.length < previous.images.length
      ? queuedEditTextForKeptImages(
          rawText,
          previous.images.map((_, index) => String(index)),
          retainedImageIds
        )
      : rawText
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
  const files = retainStillPresent(previous.files, current.files, JSON.stringify)
  const inFlight = retainStillPresent(previous.inFlight, current.inFlight, (send) => send.id)
  const queued = retainStillPresent(previous.queued ?? [], current.queued ?? [], queuedWords)
  const targetSelection = current.targetSelection
  const previousUnconfirmed = previous.unconfirmedPost
  const unconfirmedPost =
    previousUnconfirmed !== undefined &&
    current.unconfirmedPost?.id === previousUnconfirmed.id &&
    (text !== '' || (previousUnconfirmed.textLength === 0 && images.length > 0))
      ? previousUnconfirmed
      : undefined
  const candidate: MobileNativeChatSavedDraft = {
    ...(previous.sessionId !== undefined ? { sessionId: previous.sessionId } : {}),
    text,
    ...(text !== '' && previous.omitFromHistory !== undefined
      ? { omitFromHistory: previous.omitFromHistory }
      : {}),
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

// Preserve already-saved in-flight or queued sends even when stale composer text yields to a live sibling draft.
function deliveryOnlyFallback(
  fallback: MobileNativeChatSavedDraft
): MobileNativeChatSavedDraft | null {
  if (fallback.inFlight.length === 0 && (fallback.queued?.length ?? 0) === 0) {
    return null
  }
  return {
    ...(fallback.sessionId !== undefined ? { sessionId: fallback.sessionId } : {}),
    text: '',
    skills: [],
    images: [],
    files: [],
    inFlight: fallback.inFlight,
    queued: fallback.queued,
    ...(fallback.targetSelection ? { targetSelection: fallback.targetSelection } : {})
  }
}

type CategorizedDrafts = {
  untouched: [string, MobileNativeChatSavedDraft][]
  untouchedLegacy: [string, MobileNativeChatSavedDraft][]
  persistedDeliveryFallbacks: [string, MobileNativeChatSavedDraft][]
  liveDeliveryFallbacks: [string, MobileNativeChatSavedDraft][]
  modifiedPersistedFallbacks: [string, MobileNativeChatSavedDraft][]
  modifiedLegacyWithLiveSends: [string, MobileNativeChatSavedDraft][]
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
  const persistedDeliveryFallbacks: [string, MobileNativeChatSavedDraft][] = []
  const liveDeliveryFallbacks: [string, MobileNativeChatSavedDraft][] = []
  const modifiedPersistedFallbacks: [string, MobileNativeChatSavedDraft][] = []
  const modifiedLegacyWithLiveSends: [string, MobileNativeChatSavedDraft][] = []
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
      const liveDelivery = deliveryOnlyFallback(draft)
      if (fallback !== null) {
        if (previous !== undefined) {
          modifiedPersistedFallbacks.push([tabId, fallback])
          const delivery = deliveryOnlyFallback(fallback)
          if (delivery !== null) {
            persistedDeliveryFallbacks.push([tabId, delivery])
          }
        } else {
          if (liveDelivery !== null) {
            modifiedLegacyWithLiveSends.push([
              tabId,
              { ...fallback, inFlight: draft.inFlight, queued: draft.queued }
            ])
          }
          modifiedLegacyFallbacks.push([tabId, fallback])
        }
      }
      // Avoid a delivery-only stub when an unmigrated legacy tab still has legacy composer text to preserve.
      if (liveDelivery !== null && (previous !== undefined || fallback === null)) {
        liveDeliveryFallbacks.push([tabId, liveDelivery])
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
      const liveDelivery = deliveryOnlyFallback(draft)
      if (liveDelivery !== null) {
        liveDeliveryFallbacks.push([tabId, liveDelivery])
      }
    }
  }
  const byKeyLength = (
    [, a]: [string, MobileNativeChatSavedDraft],
    [, b]: [string, MobileNativeChatSavedDraft]
  ) => draftContentKey(a).length - draftContentKey(b).length
  liveDeliveryFallbacks.sort(byKeyLength)
  modifiedPersistedFallbacks.sort(byKeyLength)
  modifiedLegacyWithLiveSends.sort(byKeyLength)
  modifiedLegacyFallbacks.sort(byKeyLength)
  shrunkModified.sort((a, b) => a.size - b.size)
  expandedModified.sort((a, b) => a.size - b.size)
  // A rendered annotation batch must not displace another tab's ordinary draft.
  added.sort(
    (a, b) => Number(hasPrivateBody(a.draft)) - Number(hasPrivateBody(b.draft)) || a.size - b.size
  )
  return {
    untouched,
    untouchedLegacy,
    persistedDeliveryFallbacks,
    liveDeliveryFallbacks,
    modifiedPersistedFallbacks,
    modifiedLegacyWithLiveSends,
    modifiedLegacyFallbacks,
    shrunkModified,
    expandedModified,
    added
  }
}

type FitSavedDraftsContext = {
  persisted?: ReadonlyMap<string, MobileNativeChatSavedDraft>
  unmigratedLegacy?: ReadonlyMap<string, MobileNativeChatSavedDraft>
  clearedText?: ReadonlySet<string>
}

type FitSavedDraftsResult<Encoded> = {
  encoded: Encoded
  kept: Map<string, MobileNativeChatSavedDraft>
  omittedText: Set<string>
  unsavedTabs: Set<string>
}

export function hasUnsavedComposerContent(draft: MobileNativeChatSavedDraft): boolean {
  return (
    draft.text !== '' ||
    draft.images.length > 0 ||
    draft.files.length > 0 ||
    draft.inFlight.length > 0 ||
    (draft.queued?.length ?? 0) > 0
  )
}

export function unsavedDraftTabs(
  drafts: ReadonlyMap<string, MobileNativeChatSavedDraft>,
  persisted: ReadonlyMap<string, MobileNativeChatSavedDraft>
): Set<string> {
  const unsaved = new Set<string>()
  for (const [tabId, draft] of drafts) {
    const keptDraft = persisted.get(tabId)
    if (
      hasUnsavedComposerContent(draft) &&
      (keptDraft === undefined || draftContentKey(keptDraft) !== draftContentKey(draft))
    ) {
      unsaved.add(tabId)
    }
  }
  return unsaved
}

// Drafts that would push the value past its cap stay in memory, so a refused write never leaves sent text stored.
export function fitSavedDrafts<Encoded>(
  value: unknown,
  encode: (value: unknown) => Encoded,
  fits: (encoded: Encoded) => boolean,
  context: FitSavedDraftsContext = {}
): FitSavedDraftsResult<Encoded> {
  const { persisted, unmigratedLegacy, clearedText } = context
  const omittedText = new Set<string>()
  const all = parseSavedDrafts(value)
  const whole = encode(savedDraftsValue(all))
  if (all.size === 0 || fits(whole)) {
    return { encoded: whole, kept: all, omittedText, unsavedTabs: new Set<string>() }
  }
  const drafts = new Map([...all].filter(([, draft]) => draft.closedAt === undefined))
  const {
    untouched,
    untouchedLegacy,
    persistedDeliveryFallbacks,
    liveDeliveryFallbacks,
    modifiedPersistedFallbacks,
    modifiedLegacyWithLiveSends,
    modifiedLegacyFallbacks,
    shrunkModified,
    expandedModified,
    added
  } = categorizeDraftsForFit(drafts, persisted, unmigratedLegacy, clearedText)
  const kept = new Map<string, MobileNativeChatSavedDraft>()
  const keptLive = new Set<string>()
  const keptLiveDelivery = new Set<string>()
  let fitted = encode(null)

  const tryKeep = (tabId: string, draft: MobileNativeChatSavedDraft, live = false): boolean => {
    const previous = kept.get(tabId)
    kept.set(tabId, draft)
    const candidate = encode(savedDraftsValue(kept))
    if (fits(candidate)) {
      fitted = candidate
      if (live) {
        keptLive.add(tabId)
      }
      return true
    }
    if (previous !== undefined) {
      kept.set(tabId, previous)
    } else {
      kept.delete(tabId)
    }
    return false
  }

  const fitLive = (list: readonly { tabId: string; draft: MobileNativeChatSavedDraft }[]): void => {
    for (const { tabId, draft } of list) {
      if (!keptLive.has(tabId)) {
        tryKeep(tabId, draft, true)
      }
    }
  }

  const fitFallbacks = (
    list: readonly [string, MobileNativeChatSavedDraft][],
    allowUpgrade = false,
    markLiveDelivery = false
  ): void => {
    for (const [tabId, draft] of list) {
      const currentKept = kept.get(tabId)
      const candidate =
        !markLiveDelivery && keptLiveDelivery.has(tabId) && currentKept !== undefined
          ? { ...draft, inFlight: currentKept.inFlight, queued: currentKept.queued }
          : draft
      if (
        !keptLive.has(tabId) &&
        (allowUpgrade || !kept.has(tabId)) &&
        tryKeep(tabId, candidate) &&
        markLiveDelivery
      ) {
        keptLiveDelivery.add(tabId)
      }
    }
  }

  // Protect untouched confirmed drafts, shrunk persisted edits, and already-saved queued/in-flight sends first.
  for (const [tabId, draft] of untouched) {
    tryKeep(tabId, draft, true)
  }
  fitLive(shrunkModified.filter((entry) => entry.fromPersisted))
  fitFallbacks(persistedDeliveryFallbacks)
  for (const [tabId, draft] of untouchedLegacy) {
    tryKeep(tabId, draft, true)
  }
  fitLive(shrunkModified)
  // Fit live edits (previously saved first) and new drafts before falling back to stale composer text.
  fitLive(expandedModified)
  fitLive(added)
  fitFallbacks(liveDeliveryFallbacks, true, true)
  fitFallbacks(modifiedPersistedFallbacks, true)
  fitFallbacks(modifiedLegacyWithLiveSends, false)
  fitFallbacks(modifiedLegacyFallbacks, false)
  // What waits for a closed chat never takes the room of an open one; the last closed comes first.
  const closed = [...all].filter(([, draft]) => draft.closedAt !== undefined)
  closed.sort(([, a], [, b]) => (b.closedAt ?? 0) - (a.closedAt ?? 0))
  // What was to be sent stays before the text of any of them.
  for (const [tabId, draft] of closed) {
    const sends = deliveryOnlyFallback(draft)
    if (sends) {
      tryKeep(tabId, { ...sends, closedAt: draft.closedAt })
    }
  }
  for (const [tabId, draft] of closed) {
    const saved = persisted?.get(tabId)
    const before = saved && fallbackSavedDraft(saved, draft, clearedText?.has(tabId) ?? false)
    if (!tryKeep(tabId, draft) && before) {
      const { closedAt, inFlight, queued } = draft
      const keptWithSends = tryKeep(tabId, { ...before, closedAt, inFlight, queued })
      // With nothing to send, that was all of it.
      if (!keptWithSends && !kept.has(tabId) && deliveryOnlyFallback(draft)) {
        tryKeep(tabId, { ...before, closedAt })
      }
    }
  }
  for (const [tabId, draft] of drafts) {
    if (draft.text && kept.get(tabId)?.text !== draft.text) {
      omittedText.add(tabId)
    }
  }
  return { encoded: fitted, kept, omittedText, unsavedTabs: unsavedDraftTabs(drafts, kept) }
}
