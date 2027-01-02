import type { LoadBookkeeping } from './native-chat-composer-draft-load'
import type { AgentPickerRetainedSetup } from '#shared/agent-launch/picker/agent-launch-picker-authority'
import {
  currentDraftScope,
  captureLaunchDraftDestination,
  clearLaunchDraftSourcesForTests,
  nativeChatLaunchPromptDraftOwner,
  retainLaunchDraftSource
} from './native-chat-launch-draft-source'
import type { AgentPickerDraft } from '#shared/agent-launch/picker/agent-launch-picker'

import { sameNativeChatComposerDraftDocument } from './native-chat-composer-draft-comparison'
import type { NativeChatComposerDraftAddition } from './native-chat-composer-draft-addition'
import { markOrcaOpenedChatUsed } from '../orca-opened-chats'
import {
  canonicalLegacyBotItemQuestionDraftScope,
  structuredAgentSessionIdOfDraftScope
} from './native-chat-draft-scope'
import { reconcileNativeChatStagedDraft } from './native-chat-draft-attachment-staging'
// Memory owns drafts; storage keeps a copy shared by the API and persistence modules.

import type {
  CopiedPaneDraft,
  DeferredDraftRemoval,
  NativeChatComposerDraft,
  NativeChatComposerDraftImage,
  NativeChatComposerDraftOwner,
  StoredNativeChatComposerDraft
} from './native-chat-composer-draft-storage'

export type DraftRecord = StoredNativeChatComposerDraft & { readonly unsavedText?: string }

/** A write or removal handed to storage and not yet confirmed; `draft` is null for a removal. */
export type UnconfirmedDraftChange = {
  readonly draft: StoredNativeChatComposerDraft | null
  readonly at: number
  readonly retire?: ReadonlyMap<string, CopiedPaneDraft>
  readonly transfer?: { id: string; previous?: UnconfirmedDraftChange }
}

export const records = new Map<string, DraftRecord>()
// Sweep callers pass `<store>/<upload id>` and every attachment sits directly inside it.
const draftScopesByImageDir = new Map<string, Map<string, number>>()

export function draftScopesWithLocalImageIn(
  uploadDir: string
): ReadonlyMap<string, number> | undefined {
  return draftScopesByImageDir.get(uploadDir)
}

const legacyBotItemQuestionScopes = new Map<string, Set<string>>()

export function legacyBotItemQuestionDraftScopes(
  canonicalScope: string
): ReadonlySet<string> | undefined {
  return legacyBotItemQuestionScopes.get(canonicalScope)
}

export function readLegacyBotItemQuestionDraft(canonicalScope: string): DraftRecord | undefined {
  const scopes = legacyBotItemQuestionScopes.get(canonicalScope)
  if (!scopes) {
    return undefined
  }
  let newest: DraftRecord | undefined
  let newestScope = ''
  for (const legacyScope of scopes) {
    const candidate = records.get(legacyScope)
    if (!candidate) {
      continue
    }
    const newer =
      !newest ||
      candidate.savedAt > newest.savedAt ||
      (candidate.savedAt === newest.savedAt && legacyScope > newestScope)
    if (newer) {
      newest = candidate
      newestScope = legacyScope
    }
  }
  return newest
}

function updateLegacyBotItemQuestionScopeIndex(scope: string, present: boolean): void {
  const canonical = canonicalLegacyBotItemQuestionDraftScope(scope)
  if (!canonical) {
    return
  }
  let scopes = legacyBotItemQuestionScopes.get(canonical)
  if (present) {
    if (!scopes) {
      scopes = new Set()
      legacyBotItemQuestionScopes.set(canonical, scopes)
    }
    scopes.add(scope)
  } else if (scopes?.delete(scope) && scopes.size === 0) {
    legacyBotItemQuestionScopes.delete(canonical)
  }
}

function eligibleLocalImagePath(image: NativeChatComposerDraftImage): string | undefined {
  if (image.unavailableName !== undefined || image.connectionId) {
    return undefined
  }
  return image.path || undefined
}

function adjustDraftImageDir(scope: string, path: string, delta: number): void {
  const slash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  if (slash < 0) {
    return
  }
  const dir = path.slice(0, slash)
  let scopes = draftScopesByImageDir.get(dir)
  const next = (scopes?.get(scope) ?? 0) + delta
  if (next > 0) {
    if (!scopes) {
      scopes = new Map()
      draftScopesByImageDir.set(dir, scopes)
    }
    scopes.set(scope, next)
  } else if (scopes) {
    scopes.delete(scope)
    if (scopes.size === 0) {
      draftScopesByImageDir.delete(dir)
    }
  }
}

function updateDraftImageDirIndex(
  scope: string,
  previous?: readonly NativeChatComposerDraftImage[],
  next?: readonly NativeChatComposerDraftImage[]
): void {
  if (previous === next || (!previous?.length && !next?.length)) {
    return
  }
  const prevList = previous ?? []
  const nextList = next ?? []
  let start = 0
  const minLen = Math.min(prevList.length, nextList.length)
  while (
    start < minLen &&
    eligibleLocalImagePath(prevList[start]) === eligibleLocalImagePath(nextList[start])
  ) {
    start++
  }
  let prevEnd = prevList.length
  let nextEnd = nextList.length
  while (
    prevEnd > start &&
    nextEnd > start &&
    eligibleLocalImagePath(prevList[prevEnd - 1]) === eligibleLocalImagePath(nextList[nextEnd - 1])
  ) {
    prevEnd--
    nextEnd--
  }
  if (start === prevEnd && start === nextEnd) {
    return
  }
  if (start === prevEnd || start === nextEnd) {
    const delta = start === prevEnd ? 1 : -1
    const list = start === prevEnd ? nextList : prevList
    const end = start === prevEnd ? nextEnd : prevEnd
    for (let i = start; i < end; i++) {
      const path = eligibleLocalImagePath(list[i])
      if (path) {
        adjustDraftImageDir(scope, path, delta)
      }
    }
    return
  }
  const deltas = new Map<string, number>()
  for (let i = start; i < prevEnd; i++) {
    const path = eligibleLocalImagePath(prevList[i])
    if (path) {
      deltas.set(path, (deltas.get(path) ?? 0) - 1)
    }
  }
  for (let i = start; i < nextEnd; i++) {
    const path = eligibleLocalImagePath(nextList[i])
    if (path) {
      deltas.set(path, (deltas.get(path) ?? 0) + 1)
    }
  }
  for (const [path, delta] of deltas) {
    if (delta !== 0) {
      adjustDraftImageDir(scope, path, delta)
    }
  }
}
export type NativeChatDraftPosition = (
  | { at: 'loaded' | 'end' }
  | { at: 'selection'; from: number; to: number }
) & { target?: string; pending: boolean }
type DraftPositions = WeakMap<NativeChatComposerDraft, NativeChatDraftPosition>
export const nativeChatDraftPositions: DraftPositions = new WeakMap()

export function retireNativeChatDraftPosition(
  draft: NativeChatComposerDraft | undefined,
  target?: string
): void {
  const position = draft && nativeChatDraftPositions.get(draft)
  if (position && (target === undefined || position.target === target)) {
    position.pending = false
  }
}

/** Publish UI provenance with its exact value; only metadata-only replacements inherit it. */
export function installNativeChatDraftRecord(
  scope: string,
  draft?: DraftRecord,
  position?: NativeChatDraftPosition
): void {
  const previous = records.get(scope)
  if (
    previous &&
    draft &&
    previous.text === draft.text &&
    sameNativeChatComposerDraftDocument(previous.document, draft.document) &&
    !position
  ) {
    position = nativeChatDraftPositions.get(previous)
  } else {
    retireNativeChatDraftPosition(previous)
  }
  if (draft) {
    const sessionId = structuredAgentSessionIdOfDraftScope(scope)
    if (sessionId) {
      markOrcaOpenedChatUsed(sessionId)
    }
    if (position) {
      nativeChatDraftPositions.set(draft, position)
    }
    records.set(scope, draft)
  } else {
    records.delete(scope)
  }
  updateLegacyBotItemQuestionScopeIndex(scope, Boolean(draft))
  updateDraftImageDirIndex(scope, previous?.images, draft?.images)
  reconcileNativeChatStagedDraft(scope, draft)
}

// Changed in memory with no write issued yet; a refused write comes back here for the next flush.
export const dirtyScopes = new Set<string>()
export const unconfirmed = new Map<string, UnconfirmedDraftChange>()
/** Source deletions wait for a write containing the moved draft, including later retries. */
export const deferredRemovals = new Map<string, DeferredDraftRemoval>()
/** The revision each draft had when it moved away: its old place is removed only while it holds that. */
export const movedRevisions = new Map<string, DraftRecord>()
// Drafts whose last write storage refused; shown so the user knows they are held in memory only.
export const refusedScopes = new Set<string>()
export type DraftImageCheck = {
  image: NativeChatComposerDraftImage
  /** The object itself is the current attempt token. */
  attempt?: { authority: string }
}
export const restoredImageChecks = new Map<string, readonly DraftImageCheck[]>()
export const NO_IMAGE_CHECKS: readonly DraftImageCheck[] = []

export function restoredImageKey(image: NativeChatComposerDraftImage): string {
  return JSON.stringify([image.id, image.path, image.connectionId])
}

/** Ordinary edits prune work; restore boundaries register only newly introduced tuples. */
export function reconcileRestoredImageChecks(
  scopeKey: string,
  images: readonly NativeChatComposerDraftImage[],
  previous: readonly NativeChatComposerDraftImage[] = images
): void {
  const current = restoredImageChecks.get(scopeKey) ?? NO_IMAGE_CHECKS
  const held = new Set(
    images
      .filter((image) => image.path && image.unavailableName === undefined)
      .map(restoredImageKey)
  )
  const before = new Set(previous.map(restoredImageKey))
  const next = current.filter((entry) => held.has(restoredImageKey(entry.image)))
  for (const image of images) {
    if (held.has(restoredImageKey(image)) && !before.has(restoredImageKey(image))) {
      next.push({ image })
    }
  }
  if (next.length !== current.length || next.some((entry, index) => entry !== current[index])) {
    if (next.length) {
      restoredImageChecks.set(scopeKey, next)
    } else {
      restoredImageChecks.delete(scopeKey)
    }
  }
}
export const scopeListeners = new Map<string, Set<() => void>>()

export function subscribeToNativeChatComposerDraft(
  scopeKey: string,
  listener: () => void
): () => void {
  const destination = captureLaunchDraftDestination(scopeKey)
  scopeKey = currentDraftScope(scopeKey)
  const member = () => listener()
  const listeners = scopeListeners.get(scopeKey) ?? new Set()
  scopeListeners.set(scopeKey, listeners)
  listeners.add(member)
  return () => {
    const current = scopeListeners.get(destination?.scopeKey ?? scopeKey)
    current?.delete(member)
    if (current?.size === 0) {
      scopeListeners.delete(destination?.scopeKey ?? scopeKey)
    }
  }
}

export const load: LoadBookkeeping = {
  hydrated: false,
  gaveUp: false,
  appendSequence: 0,
  editedBeforeLoad: new Set(),
  appendsBeforeLoad: new Map(),
  deletionsBeforeLoad: []
}

let draftInventoryVersion = 0
const draftInventoryListeners = new Set<() => void>()

export function subscribeToNativeChatComposerDraftInventory(listener: () => void): () => void {
  draftInventoryListeners.add(listener)
  return () => {
    draftInventoryListeners.delete(listener)
  }
}

export function getNativeChatComposerDraftInventoryVersion(): number {
  return draftInventoryVersion
}

export function notifyNativeChatComposerDraftInventory(): void {
  draftInventoryVersion += 1
  draftInventoryListeners.forEach((listener) => listener())
}

let lastSavedAt = 0

/** Monotonic within a run, so drafts changed in the same millisecond still age in order. */
export function nextSavedAt(after = 0): number {
  lastSavedAt = Math.max(Date.now(), lastSavedAt + 1, after + 1)
  return lastSavedAt
}

export function notifyScope(scopeKey: string): void {
  scopeListeners.get(currentDraftScope(scopeKey))?.forEach((listener) => listener())
  const canonical = canonicalLegacyBotItemQuestionDraftScope(scopeKey)
  if (canonical) {
    scopeListeners.get(canonical)?.forEach((listener) => listener())
  }
}

/** Setup options are authored input: the first change retains the setup, notifying its draft listeners. */
export function writeLaunchSetupOptions(
  scope: string,
  draft: AgentPickerDraft,
  slot = '',
  retained?: AgentPickerRetainedSetup
): void {
  const setup = retainLaunchDraftSource(scope)
  if (setup) {
    setup.options ??= new Map()
    const record = retained ??
      setup.options.get(slot) ?? {
        target: undefined,
        agent: draft.agent,
        source: undefined,
        draft,
        active: false
      }
    record.draft = draft
    setup.options.set(slot, record)
    notifyScope(scope)
  }
}

/** A local change not yet in storage, which a write from another window must not replace. */
export function hasLocalChange(scopeKey: string): boolean {
  return dirtyScopes.has(scopeKey) || unconfirmed.has(scopeKey)
}

export function hasUnsavedNativeChatComposerDraftChange(scopeKey: string): boolean {
  return hasLocalChange(currentDraftScope(scopeKey))
}

export function clearDraftMemoryForTests(): void {
  retireNativeChatComposerSubmissionsWhere(() => true)
  clearLaunchDraftSourcesForTests()
  resolveOwner = null
  for (const draft of records.values()) {
    retireNativeChatDraftPosition(draft)
  }
  records.clear()
  legacyBotItemQuestionScopes.clear()
  draftScopesByImageDir.clear()
  dirtyScopes.clear()
  unconfirmed.clear()
  deferredRemovals.clear()
  movedRevisions.clear()
  refusedScopes.clear()
  restoredImageChecks.clear()
  lastSavedAt = 0
  load.hydrated = false
  load.gaveUp = false
  load.appendSequence = 0
  load.editedBeforeLoad.clear()
  load.appendsBeforeLoad.clear()
  load.deletionsBeforeLoad.length = 0
}

export type NativeChatDraftAppend =
  | (NativeChatComposerDraftAddition & { readonly independent?: true })
  | ((draft: NativeChatComposerDraft) => NativeChatComposerDraft)
export const appendListeners = new Map<
  string,
  Set<(addition: NativeChatDraftAppend, previous: NativeChatComposerDraft) => void>
>()
export function subscribeToNativeChatComposerDraftAppend(
  scope: string,
  listener: (addition: NativeChatDraftAppend, previous: NativeChatComposerDraft) => void
): () => void {
  const destination = captureLaunchDraftDestination(scope)
  scope = currentDraftScope(scope)
  const member = (addition: NativeChatDraftAppend, previous: NativeChatComposerDraft) =>
    listener(addition, previous)
  const scoped = appendListeners.get(scope) ?? new Set()
  appendListeners.set(scope, scoped)
  scoped.add(member)
  return () => {
    const current = appendListeners.get(destination?.scopeKey ?? scope)
    current?.delete(member)
    if (current?.size === 0) {
      appendListeners.delete(destination?.scopeKey ?? scope)
    }
  }
}

export function notifyDraftAppend(
  scope: string,
  addition: NativeChatDraftAppend,
  previous: NativeChatComposerDraft
): void {
  appendListeners.get(currentDraftScope(scope))?.forEach((listener) => listener(addition, previous))
}

export type NativeChatEditDraftDestination = { scopeKey: string; active: boolean }
export const ephemeralDrafts = new Map<string, NativeChatEditDraftDestination>()

export function captureNativeChatEditDraftDestination(
  scopeKey: string
): NativeChatEditDraftDestination | undefined {
  return captureLaunchDraftDestination(scopeKey) ?? ephemeralDrafts.get(scopeKey)
}

export function redirectNativeChatEditDraft(scopeKey: string, destination: string): void {
  const target = ephemeralDrafts.get(scopeKey)
  if (target) {
    target.scopeKey = destination
  }
}

export {
  isNativeChatEditDraft,
  isNativeChatSetupDraft,
  isNativeChatMemoryOnlyDraft
} from './native-chat-draft-scope'

export function closeNativeChatEditDraft(scopeKey: string): void {
  const target = ephemeralDrafts.get(scopeKey)
  if (target?.scopeKey === scopeKey) {
    target.active = false
  }
  ephemeralDrafts.delete(scopeKey)
  installNativeChatDraftRecord(scopeKey)
  notifyScope(scopeKey)
}

let resolveOwner: ((scopeKey: string) => NativeChatComposerDraftOwner | undefined) | null = null

/** Names the workspace a scope's chat belongs to, so a new draft can record its owner. */
export function setNativeChatComposerDraftOwnerResolver(
  resolver: (scopeKey: string) => NativeChatComposerDraftOwner | undefined
): void {
  resolveOwner = resolver
}

export function resolveNativeChatComposerDraftOwner(
  scopeKey: string
): NativeChatComposerDraftOwner | undefined {
  return nativeChatLaunchPromptDraftOwner(scopeKey) ?? resolveOwner?.(scopeKey)
}

export type DraftSubmission = {
  scopeKey: string
  draft: (NativeChatComposerDraft & { owner?: NativeChatComposerDraftOwner }) | undefined
  stopObserving: () => void
}
export const submissions = new Map<string, Set<DraftSubmission>>()

/** Each send retains its own full source until a recipient owns it; removal revokes its write authority.
 *  `owner` names the chat's host when the caller knows it better than the current route does. */
export function captureNativeChatComposerSubmission(
  scopeKey: string,
  owner?: NativeChatComposerDraftOwner
) {
  scopeKey = currentDraftScope(scopeKey)
  const current = records.get(scopeKey)
  const submission: DraftSubmission = {
    scopeKey,
    draft: {
      ...(current ?? { text: '', images: [] }),
      owner: current?.owner ?? owner ?? resolveNativeChatComposerDraftOwner(scopeKey)
    },
    stopObserving: () => {}
  }
  const scoped = submissions.get(scopeKey) ?? new Set<DraftSubmission>()
  scoped.add(submission)
  submissions.set(scopeKey, scoped)
  return submission
}

export function releaseNativeChatComposerSubmission(scopeKey: string, submission: DraftSubmission) {
  scopeKey = submission.scopeKey
  const draft = submission.draft
  submission.draft = undefined
  submission.stopObserving()
  submission.stopObserving = () => {}
  const scoped = submissions.get(scopeKey)
  scoped?.delete(submission)
  if (scoped?.size === 0) {
    submissions.delete(scopeKey)
  }
  return draft
}

export function retireNativeChatComposerSubmissionsWhere(
  matches: (scopeKey: string, draft: StoredNativeChatComposerDraft | undefined) => boolean
): void {
  for (const [scopeKey, scoped] of submissions) {
    for (const submission of scoped) {
      if (matches(scopeKey, submission.draft ? { ...submission.draft, savedAt: 0 } : undefined)) {
        releaseNativeChatComposerSubmission(scopeKey, submission)
      }
    }
  }
}
