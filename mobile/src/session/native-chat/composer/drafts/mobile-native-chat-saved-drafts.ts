import type { AgentJournalSkillRef } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import { nativeChatReplyQuoteOf } from '../../../../../../src/shared/native-chat/input/quotes/native-chat-reply-quote'
import { isStructuredAgentSessionTargetSelection } from '../../../../../../src/shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type { StructuredAgentSessionTargetSelection } from '../../../../../../src/shared/agent-session/requests/structured-agent-session-send-mutation'
import { isPlainRecord } from '../../../../../../src/shared/validation/plain-record'
import {
  createUnconfirmedPost,
  type MobileNativeChatSavedFile,
  type MobileNativeChatSavedImage,
  type MobileNativeChatUnconfirmedPost
} from './mobile-native-chat-saved-payloads'

// The saved shape of a workspace's chat drafts, `{chatDrafts: {[tabId]: draft}}`, in either store.

// A send whose clear was saved before its outcome was known; reopening keeps it or hands it back.
export type MobileNativeChatInFlightSend = {
  id: string
  kind: 'terminal' | 'structured'
  text: string
  skills: readonly AgentJournalSkillRef[]
  images: readonly MobileNativeChatSavedImage[]
  files: readonly MobileNativeChatSavedFile[]
  sessionId: string | null
  clientMessageId?: string
  priorClientMessageIds?: readonly string[]
  priorAttemptAccepted?: true
  normalizedText: string
  baselineTailMessageId: string | null
  queuedDuringWork?: boolean
  command?: boolean
  reply?: true
  replySourceMessageId?: string
  queueSequence?: number
  previouslyUnconfirmed?: boolean
  // Set only for a queued send, so either one sends it back to the queue.
  alternate?: true
  goal?: true
  targetSelection?: StructuredAgentSessionTargetSelection
}

export type MobileNativeChatSavedTargetSelection = {
  agent: string
  options?: Readonly<Record<string, string>>
  permissionMode?: string
  modelLabel?: string
  pickedFromAgent: string
}

// A message queued while the desktop was out; it comes back paused, never sent by itself.
export type MobileNativeChatSavedQueuedSend = {
  text: string
  sessionId?: string
  clientMessageId?: string
  priorClientMessageIds?: readonly string[]
  seq?: number
  replySourceMessageId?: string
  unconfirmed?: true
  alternate?: true
  goal?: true
  skills: readonly AgentJournalSkillRef[]
  skillOrigin: string | null
  images: readonly MobileNativeChatSavedImage[]
  files: readonly MobileNativeChatSavedFile[]
  targetSelection?: StructuredAgentSessionTargetSelection
}

export type MobileNativeChatSavedDraft = {
  // Finds the chat again when it was reopened under a new tab id.
  sessionId?: string
  text: string
  skills: readonly AgentJournalSkillRef[]
  skillOrigin?: string
  images: readonly MobileNativeChatSavedImage[]
  files: readonly MobileNativeChatSavedFile[]
  inFlight: readonly MobileNativeChatInFlightSend[]
  queued?: readonly MobileNativeChatSavedQueuedSend[]
  targetSelection?: MobileNativeChatSavedTargetSelection
  unconfirmedPost?: MobileNativeChatUnconfirmedPost
}

function parseList<T>(value: unknown, parse: (item: Record<string, unknown>) => T | null): T[] {
  return Array.isArray(value)
    ? value.flatMap((item) => {
        const parsed = isPlainRecord(item) ? parse(item) : null
        return parsed === null ? [] : [parsed]
      })
    : []
}

function parsePriorClientMessageIds(value: unknown): { priorClientMessageIds?: string[] } {
  if (!Array.isArray(value)) {
    return {}
  }
  const ids = [...new Set(value.filter((id): id is string => typeof id === 'string' && id !== ''))]
  return ids.length ? { priorClientMessageIds: ids } : {}
}

const parseSkill = (skill: Record<string, unknown>): AgentJournalSkillRef | null =>
  typeof skill.name === 'string' && typeof skill.path === 'string'
    ? { name: skill.name, path: skill.path }
    : null

const parseImage = (image: Record<string, unknown>): MobileNativeChatSavedImage | null =>
  typeof image.path === 'string' && image.path !== '' ? { path: image.path } : null

const parseFile = (file: Record<string, unknown>): MobileNativeChatSavedFile | null =>
  typeof file.path === 'string' &&
  typeof file.name === 'string' &&
  typeof file.mime === 'string' &&
  typeof file.byteLength === 'number'
    ? { name: file.name, mime: file.mime, byteLength: file.byteLength, path: file.path }
    : null

function parseSendMode(
  send: Record<string, unknown>
): Pick<MobileNativeChatSavedQueuedSend, 'alternate' | 'goal'> {
  return {
    ...(send.alternate === true ? { alternate: true } : {}),
    ...(send.goal === true ? { goal: true } : {})
  }
}

function parseInFlight(send: Record<string, unknown>): MobileNativeChatInFlightSend | null {
  if (
    typeof send.id !== 'string' ||
    (send.kind !== 'terminal' && send.kind !== 'structured') ||
    typeof send.text !== 'string' ||
    typeof send.normalizedText !== 'string'
  ) {
    return null
  }
  const sessionId = typeof send.sessionId === 'string' ? send.sessionId : null
  // Earlier local builds persisted scoped retries without the reply marker.
  const reply =
    send.reply === true ||
    (sessionId !== null && send.command !== true && nativeChatReplyQuoteOf(send.text) !== null)
  const targetSelection = parseTarget(send.targetSelection)
  return {
    id: send.id,
    kind: send.kind,
    text: send.text,
    skills: parseList(send.skills, parseSkill),
    images: parseList(send.images, parseImage),
    files: parseList(send.files, parseFile),
    sessionId,
    ...(typeof send.clientMessageId === 'string' ? { clientMessageId: send.clientMessageId } : {}),
    ...(reply && sessionId && send.kind === 'structured'
      ? {
          ...parsePriorClientMessageIds(send.priorClientMessageIds),
          ...(send.priorAttemptAccepted === true ? { priorAttemptAccepted: true } : {})
        }
      : {}),
    normalizedText: send.normalizedText,
    baselineTailMessageId:
      typeof send.baselineTailMessageId === 'string' ? send.baselineTailMessageId : null,
    ...(send.queuedDuringWork === true ? { queuedDuringWork: true } : {}),
    ...(send.command === true ? { command: true } : {}),
    ...(reply ? { reply: true } : {}),
    ...(typeof send.replySourceMessageId === 'string' && send.replySourceMessageId
      ? { replySourceMessageId: send.replySourceMessageId }
      : {}),
    ...(typeof send.queueSequence === 'number' && Number.isSafeInteger(send.queueSequence)
      ? { queueSequence: send.queueSequence }
      : {}),
    ...(reply ? { previouslyUnconfirmed: send.previouslyUnconfirmed !== false } : {}),
    ...parseSendMode(send),
    ...(targetSelection ? { targetSelection } : {})
  }
}

const parseTarget = (value: unknown): StructuredAgentSessionTargetSelection | undefined =>
  isStructuredAgentSessionTargetSelection(value)
    ? {
        agent: value.agent,
        ...(value.options && { options: { ...value.options } }),
        ...(value.permissionMode && { permissionMode: value.permissionMode })
      }
    : undefined

const parseSavedTarget = (value: unknown): MobileNativeChatSavedTargetSelection | undefined => {
  if (
    !isPlainRecord(value) ||
    typeof value.pickedFromAgent !== 'string' ||
    !value.pickedFromAgent
  ) {
    return undefined
  }
  const target = parseTarget(value)
  return target
    ? {
        ...target,
        ...(typeof value.modelLabel === 'string' &&
          value.modelLabel && { modelLabel: value.modelLabel }),
        pickedFromAgent: value.pickedFromAgent
      }
    : undefined
}

function parseQueued(send: Record<string, unknown>): MobileNativeChatSavedQueuedSend | null {
  if (typeof send.text !== 'string') {
    return null
  }
  const targetSelection = parseTarget(send.targetSelection)
  return {
    text: send.text,
    ...(typeof send.sessionId === 'string' ? { sessionId: send.sessionId } : {}),
    ...(typeof send.sessionId === 'string' &&
    typeof send.clientMessageId === 'string' &&
    send.clientMessageId.length > 0
      ? { clientMessageId: send.clientMessageId }
      : {}),
    ...(typeof send.sessionId === 'string'
      ? parsePriorClientMessageIds(send.priorClientMessageIds)
      : {}),
    ...(typeof send.seq === 'number' && Number.isSafeInteger(send.seq) ? { seq: send.seq } : {}),
    ...(typeof send.replySourceMessageId === 'string' && send.replySourceMessageId
      ? { replySourceMessageId: send.replySourceMessageId }
      : {}),
    ...(send.unconfirmed === true ? { unconfirmed: true } : {}),
    ...parseSendMode(send),
    skills: parseList(send.skills, parseSkill),
    skillOrigin: typeof send.skillOrigin === 'string' ? send.skillOrigin : null,
    images: parseList(send.images, parseImage),
    files: parseList(send.files, parseFile),
    ...(targetSelection ? { targetSelection } : {})
  }
}

const parseUnconfirmedPost = (value: unknown): MobileNativeChatUnconfirmedPost | undefined => {
  if (!isPlainRecord(value) || typeof value.id !== 'string' || value.id === '') {
    return undefined
  }
  const restoredHash =
    typeof value.restoredHash === 'string' && value.restoredHash !== ''
      ? value.restoredHash
      : undefined
  if (
    typeof value.textHash === 'string' &&
    value.textHash !== '' &&
    typeof value.textLength === 'number' &&
    Number.isSafeInteger(value.textLength) &&
    value.textLength >= 0 &&
    typeof value.imagesHash === 'string' &&
    value.imagesHash !== ''
  ) {
    return {
      id: value.id,
      textHash: value.textHash,
      textLength: value.textLength,
      imagesHash: value.imagesHash,
      ...(restoredHash ? { restoredHash } : {})
    }
  }
  if (typeof value.text === 'string') {
    return createUnconfirmedPost(
      value.id,
      value.text,
      parseList(value.images, parseImage),
      restoredHash
    )
  }
  return undefined
}

// Anything else, including an older build's terminal drafts, reads as no drafts.
export function parseSavedDrafts(value: unknown): Map<string, MobileNativeChatSavedDraft> {
  const saved = new Map<string, MobileNativeChatSavedDraft>()
  if (!isPlainRecord(value) || !isPlainRecord(value.chatDrafts)) {
    return saved
  }
  for (const [tabId, draft] of Object.entries(value.chatDrafts)) {
    if (!isPlainRecord(draft) || typeof draft.text !== 'string') {
      continue
    }
    const targetSelection = parseSavedTarget(draft.targetSelection)
    const unconfirmedPost = parseUnconfirmedPost(draft.unconfirmedPost)
    const parsed: MobileNativeChatSavedDraft = {
      ...(typeof draft.sessionId === 'string' ? { sessionId: draft.sessionId } : {}),
      text: draft.text,
      skills: parseList(draft.skills, parseSkill),
      skillOrigin: typeof draft.skillOrigin === 'string' ? draft.skillOrigin : undefined,
      images: parseList(draft.images, parseImage),
      files: parseList(draft.files, parseFile),
      inFlight: parseList(draft.inFlight, parseInFlight),
      queued: parseList(draft.queued, parseQueued),
      ...(targetSelection ? { targetSelection } : {}),
      ...(unconfirmedPost ? { unconfirmedPost } : {})
    }
    if (isSavedDraftKept(parsed)) {
      saved.set(tabId, parsed)
    }
  }
  return saved
}

export function isSavedDraftKept(draft: MobileNativeChatSavedDraft): boolean {
  return (
    draft.text !== '' ||
    draft.images.length > 0 ||
    draft.files.length > 0 ||
    draft.inFlight.length > 0 ||
    (draft.queued?.length ?? 0) > 0 ||
    draft.targetSelection !== undefined
  )
}

export function savedDraftsValue(drafts: ReadonlyMap<string, MobileNativeChatSavedDraft>): unknown {
  return drafts.size === 0 ? null : { chatDrafts: Object.fromEntries(drafts) }
}

const draftContentKey = ({ sessionId: _sessionId, ...rest }: MobileNativeChatSavedDraft): string =>
  JSON.stringify(rest)

function resolveMovedTab(
  movedTabs: ReadonlyMap<string, string>,
  tabId: string
): { target: string; hops: number } {
  let current = tabId
  let hops = 0
  const seen = new Set<string>()
  while (movedTabs.has(current) && !seen.has(current)) {
    seen.add(current)
    current = movedTabs.get(current)!
    hops += 1
  }
  return { target: current, hops }
}

function rekeyMovedDrafts(
  movedTabs: ReadonlyMap<string, string>,
  drafts: ReadonlyMap<string, MobileNativeChatSavedDraft>
): Map<string, MobileNativeChatSavedDraft> {
  if (movedTabs.size === 0) {
    return new Map(drafts)
  }
  const rekeyed = new Map<string, MobileNativeChatSavedDraft>()
  const bestHops = new Map<string, number>()
  for (const [tabId, draft] of drafts) {
    const { target, hops } = resolveMovedTab(movedTabs, tabId)
    if (hops < (bestHops.get(target) ?? Infinity)) {
      bestHops.set(target, hops)
      rekeyed.set(target, draft)
    }
  }
  return rekeyed
}

export type PersistedDraftTracker = {
  current: () => ReadonlyMap<string, MobileNativeChatSavedDraft>
  movedTabs: () => ReadonlyMap<string, string>
  rekey: (
    drafts: ReadonlyMap<string, MobileNativeChatSavedDraft>
  ) => Map<string, MobileNativeChatSavedDraft>
  writeSeq: () => number
  hasUnconfirmedWrite: () => boolean
  isCurrentCommit: (seq: number) => boolean
  beginWrite: () => number
  commit: (seq: number, kept: ReadonlyMap<string, MobileNativeChatSavedDraft>) => boolean
  markAmbiguous: (seq: number) => void
  resetFromRead: (drafts: ReadonlyMap<string, MobileNativeChatSavedDraft>) => void
  reconcile: (readAtSeq: number, live: ReadonlyMap<string, MobileNativeChatSavedDraft>) => void
  moveTabs: (moved: ReadonlyMap<string, string>) => void
}

export function createPersistedDraftTracker(): PersistedDraftTracker {
  let persisted: ReadonlyMap<string, MobileNativeChatSavedDraft> = new Map()
  const movedTabs = new Map<string, string>()
  let writeSeq = 0
  let persistedWriteSeq = 0
  let ambiguousWriteSeq = 0
  return {
    current: () => persisted,
    movedTabs: () => movedTabs,
    rekey: (drafts) => rekeyMovedDrafts(movedTabs, drafts),
    writeSeq: () => writeSeq,
    hasUnconfirmedWrite: () => writeSeq > persistedWriteSeq,
    isCurrentCommit: (seq) => seq === persistedWriteSeq && ambiguousWriteSeq <= persistedWriteSeq,
    beginWrite: () => ++writeSeq,
    commit: (seq, kept) => {
      if (seq > persistedWriteSeq && seq >= ambiguousWriteSeq) {
        persistedWriteSeq = seq
        persisted = rekeyMovedDrafts(movedTabs, kept)
        return true
      }
      return false
    },
    markAmbiguous: (seq) => {
      if (seq > ambiguousWriteSeq) {
        ambiguousWriteSeq = seq
      }
    },
    resetFromRead: (drafts) => {
      persisted = rekeyMovedDrafts(movedTabs, drafts)
      persistedWriteSeq = writeSeq
      ambiguousWriteSeq = writeSeq
    },
    reconcile: (readAtSeq, live) => {
      if (persistedWriteSeq <= readAtSeq && ambiguousWriteSeq <= readAtSeq) {
        persisted = rekeyMovedDrafts(movedTabs, live)
        persistedWriteSeq = Math.max(persistedWriteSeq, readAtSeq)
      }
    },
    moveTabs: (moved) => {
      if (moved.size === 0) {
        return
      }
      for (const [from, to] of moved) {
        movedTabs.delete(to)
        movedTabs.set(from, to)
      }
      persisted = rekeyMovedDrafts(movedTabs, persisted)
    }
  }
}

export function remainingUnmigratedLegacyDrafts(
  unmigratedLegacy: ReadonlyMap<string, MobileNativeChatSavedDraft>,
  movedTabs: ReadonlyMap<string, string>,
  value: unknown,
  kept: ReadonlyMap<string, MobileNativeChatSavedDraft>
): Map<string, MobileNativeChatSavedDraft> {
  const liveDrafts = rekeyMovedDrafts(movedTabs, parseSavedDrafts(value))
  const keptDrafts = rekeyMovedDrafts(movedTabs, kept)
  const remaining = new Map<string, MobileNativeChatSavedDraft>()
  for (const [tabId, legacyDraft] of unmigratedLegacy) {
    const { target } = resolveMovedTab(movedTabs, tabId)
    const current = liveDrafts.get(target)
    if (
      current !== undefined &&
      !keptDrafts.has(target) &&
      legacyDraft.text === current.text &&
      draftContentKey(legacyDraft) === draftContentKey(current)
    ) {
      remaining.set(target, legacyDraft)
    }
  }
  return remaining
}

// Fit untouched saved drafts first, then unmigrated legacy drafts, then modified (smallest first), then added.
function orderDraftsForFit(
  drafts: ReadonlyMap<string, MobileNativeChatSavedDraft>,
  persisted?: ReadonlyMap<string, MobileNativeChatSavedDraft>,
  unmigratedLegacy?: ReadonlyMap<string, MobileNativeChatSavedDraft>
): [string, MobileNativeChatSavedDraft][] {
  const untouched: [string, MobileNativeChatSavedDraft][] = []
  const untouchedLegacy: [string, MobileNativeChatSavedDraft][] = []
  const modified: { tabId: string; draft: MobileNativeChatSavedDraft; size: number }[] = []
  const added: { tabId: string; draft: MobileNativeChatSavedDraft; size: number }[] = []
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
      modified.push({ tabId, draft, size: serialized.length })
    } else {
      added.push({ tabId, draft, size: serialized.length })
    }
  }
  modified.sort((a, b) => a.size - b.size)
  added.sort((a, b) => a.size - b.size)
  return [
    ...untouched,
    ...untouchedLegacy,
    ...modified.map(({ tabId, draft }): [string, MobileNativeChatSavedDraft] => [tabId, draft]),
    ...added.map(({ tabId, draft }): [string, MobileNativeChatSavedDraft] => [tabId, draft])
  ]
}

// Drafts that would push the value past its cap stay in memory, so a refused write never leaves sent text stored.
export function fitSavedDrafts<Encoded>(
  value: unknown,
  encode: (value: unknown) => Encoded,
  fits: (encoded: Encoded) => boolean,
  omittedText: Set<string>,
  persisted?: ReadonlyMap<string, MobileNativeChatSavedDraft>,
  unmigratedLegacy?: ReadonlyMap<string, MobileNativeChatSavedDraft>
): { encoded: Encoded; kept: Map<string, MobileNativeChatSavedDraft> } {
  omittedText.clear()
  const drafts = parseSavedDrafts(value)
  const whole = encode(savedDraftsValue(drafts))
  if (drafts.size === 0 || fits(whole)) {
    return { encoded: whole, kept: drafts }
  }
  const kept = new Map<string, MobileNativeChatSavedDraft>()
  let fitted = encode(null)
  for (const [tabId, draft] of orderDraftsForFit(drafts, persisted, unmigratedLegacy)) {
    kept.set(tabId, draft)
    const candidate = encode(savedDraftsValue(kept))
    if (fits(candidate)) {
      fitted = candidate
    } else {
      kept.delete(tabId)
      if (draft.text) {
        omittedText.add(tabId)
      }
    }
  }
  return { encoded: fitted, kept }
}
